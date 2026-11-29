import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DomainEventOf } from '../../../common/events/domain-events';
import { JIRA_GATEWAY, JiraGateway } from './jira-gateway.port';

const DEREGISTER_BUDGET_MS = 5_000;
const DAY_MS = 86_400_000;

/** jira-sync tables keyed by `board_id`; `sync_logs` follows `jira_issue_mappings` by FK. */
const BOARD_TABLES = [
  'jira_issue_mappings',
  'sync_conflict_log',
  'jira_status_mappings',
  'jira_webhooks',
  'jira_oauth_states',
  'jira_connections',
] as const;

/**
 * Drops what jira-sync keeps for a deleted board or card. Boards and cards live in another
 * module, so there is no FK to cascade from: the `board.deleted` / `card.deleted` events (and
 * the webhook sweep, for a board whose event was lost) trigger it. Also purges old sync logs.
 */
@Injectable()
export class JiraDataCleanupService {
  private readonly logger = new Logger(JiraDataCleanupService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(JIRA_GATEWAY) private readonly gateway: JiraGateway,
    private readonly config: ConfigService,
  ) {}

  /** Runs in the background: the board delete never waits for Atlassian. */
  @OnEvent('board.deleted')
  onBoardDeleted(event: DomainEventOf<'board.deleted'>): void {
    void this.purgeBoard(event.boardId).catch((error: unknown) =>
      this.logger.error(`board=${event.boardId} outcome=cleanup-failed error=${message(error)}`),
    );
  }

  @OnEvent('card.deleted')
  async onCardDeleted(event: DomainEventOf<'card.deleted'>): Promise<void> {
    const { cardId } = event.payload;
    await this.dataSource.transaction(async (manager) => {
      await manager.query(`DELETE FROM jira_issue_mappings WHERE card_id = $1`, [cardId]);
      await manager.query(`DELETE FROM sync_conflict_log WHERE card_id = $1`, [cardId]);
      // An IN_PROGRESS row belongs to the worker; it finds no link and finishes as `unlinked`.
      await manager.query(
        `DELETE FROM sync_outbox WHERE card_id = $1 AND status <> 'IN_PROGRESS'`,
        [cardId],
      );
    });
  }

  /**
   * Deregisters the board's Jira webhook (best effort, while the connection still exists), then
   * deletes the connection, tokens, webhook, mappings, conflicts, OAuth states and queued work.
   */
  async purgeBoard(boardId: string): Promise<void> {
    const [hook] = await this.dataSource.query<Array<{ webhook_id: number }>>(
      `SELECT webhook_id FROM jira_webhooks WHERE board_id = $1`,
      [boardId],
    );
    if (hook) {
      await this.gateway
        .deleteWebhooks({
          boardId,
          webhookIds: [hook.webhook_id],
          timeBudgetMs: DEREGISTER_BUDGET_MS,
        })
        .catch((error: unknown) =>
          this.logger.warn(`board=${boardId} outcome=deregister-failed error=${message(error)}`),
        );
    }
    await this.dataSource.transaction(async (manager) => {
      for (const table of BOARD_TABLES) {
        await manager.query(`DELETE FROM ${table} WHERE board_id = $1`, [boardId]);
      }
      await manager.query(
        `DELETE FROM sync_outbox WHERE board_id = $1 AND status <> 'IN_PROGRESS'`,
        [boardId],
      );
    });
    this.logger.log(`board=${boardId} outcome=jira-data-deleted`);
  }

  /** Retention: deletes sync logs older than `SYNC_LOG_RETENTION_DAYS` (default 30). */
  async purgeSyncLogs(now = new Date()): Promise<number> {
    const days = this.config.get<number>('jira.syncLogRetentionDays') ?? 30;
    const [, deleted] = await this.dataSource.query<[unknown, number]>(
      `DELETE FROM sync_logs WHERE "createdAt" < $1`,
      [new Date(now.getTime() - days * DAY_MS)],
    );
    return deleted;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown';
}
