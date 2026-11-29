import {
  BadGatewayException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { OutboxService } from '../../../common/outbox/outbox.service';
import { OutboxWorker } from '../../../common/outbox/outbox.worker';
import { BOARDS_FACADE, BoardsFacade } from '../../boards';
import {
  ConflictResolution,
  SyncConflictLogEntity,
} from '../infrastructure/persistence/sync-conflict-log.entity';
import { toHttpError } from './jira-errors.mapper';
import { JIRA_GATEWAY, JiraGateway } from './jira-gateway.port';
import { JiraStatusMappingService } from './jira-status-mapping.service';

const JIRA_CALL_BUDGET_MS = 5_000;

export interface ConflictView {
  id: string;
  boardId: string;
  cardId: string;
  jiraIssueKey: string;
  boardColumnId: string;
  boardStatus: string;
  boardChangedAt: string;
  jiraColumnId: string;
  jiraStatus: string;
  jiraChangedAt: string;
  detectedAt: string;
  resolution: ConflictResolution;
  resolvedAt: string | null;
  resolvedById: string | null;
}

export interface ConflictPageView {
  items: ConflictView[];
  nextCursor: string | null;
}

const toView = (row: SyncConflictLogEntity): ConflictView => ({
  id: row.id,
  boardId: row.boardId,
  cardId: row.cardId,
  jiraIssueKey: row.jiraIssueKey,
  boardColumnId: row.boardColumnId,
  boardStatus: row.boardStatus,
  boardChangedAt: row.boardChangedAt.toISOString(),
  jiraColumnId: row.jiraColumnId,
  jiraStatus: row.jiraStatus,
  jiraChangedAt: row.jiraChangedAt.toISOString(),
  detectedAt: row.createdAt.toISOString(),
  resolution: row.resolution,
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
  resolvedById: row.resolvedById,
});

/** Lists and resolves logged sync conflicts (board admins only). */
@Injectable()
export class JiraSyncConflictsService {
  constructor(
    @InjectRepository(SyncConflictLogEntity)
    private readonly conflicts: Repository<SyncConflictLogEntity>,
    private readonly statusMappings: JiraStatusMappingService,
    @Inject(JIRA_GATEWAY) private readonly gateway: JiraGateway,
    @Inject(BOARDS_FACADE) private readonly boards: BoardsFacade,
    private readonly outbox: OutboxService,
    private readonly worker: OutboxWorker,
  ) {}

  /** Newest first; the cursor is the id of the last item of the previous page. */
  async list(
    userId: string,
    boardId: string,
    limit = 50,
    cursor?: string,
  ): Promise<ConflictPageView> {
    await this.statusMappings.requireRole(userId, boardId, true);
    const query = this.conflicts
      .createQueryBuilder('c')
      .where('c.boardId = :boardId', { boardId })
      .orderBy('c.createdAt', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .limit(limit + 1);
    if (cursor) {
      query.andWhere(
        `(c.createdAt, c.id) < (SELECT p."createdAt", p.id FROM sync_conflict_log p
            WHERE p.id = :cursor AND p.board_id = :boardId)`,
        { cursor },
      );
    }
    const rows = await query.getMany();
    const items = rows.slice(0, limit).map(toView);
    return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
  }

  /**
   * `jira` aligns the card with Jira's current status; `boardsync` moves the card back to the
   * BoardSync column and queues the matching Jira transition in the outbox, so it keeps the
   * card's order with any other queued move. The conflict is claimed so it is resolved once.
   */
  async resolve(
    userId: string,
    conflictId: string,
    resolution: ConflictResolution,
  ): Promise<ConflictView> {
    const conflict = await this.conflicts.findOne({ where: { id: conflictId } });
    if (!conflict) throw new NotFoundException('Conflict not found');
    await this.statusMappings.requireRole(userId, conflict.boardId, true);

    if (resolution === 'boardsync') {
      await this.keepBoardSync(conflict, userId);
      return toView((await this.conflicts.findOne({ where: { id: conflictId } })) ?? conflict);
    }

    const claimed = await this.conflicts.update(
      { id: conflictId, resolvedAt: IsNull() },
      { resolution, resolvedAt: new Date(), resolvedById: userId },
    );
    if (!claimed.affected) throw new ConflictException('The conflict is already resolved');

    try {
      await this.keepJira(conflict);
    } catch (error) {
      await this.conflicts.update(
        { id: conflictId },
        { resolution: 'jira', resolvedAt: null, resolvedById: null },
      );
      throw toHttpError(error);
    }
    const resolved = await this.conflicts.findOne({ where: { id: conflictId } });
    return toView(resolved ?? conflict);
  }

  private async keepJira(conflict: SyncConflictLogEntity): Promise<void> {
    const linked = await this.statusMappings.requireLinkedBoard(conflict.boardId);
    const issue = await this.gateway.getIssue({
      boardId: conflict.boardId,
      issueIdOrKey: conflict.jiraIssueKey,
      timeBudgetMs: JIRA_CALL_BUDGET_MS,
    });
    const columns = await this.statusMappings.columnsByStatus(linked, [issue.status]);
    const columnId = columns.get(issue.status.id);
    if (!columnId) throw new BadGatewayException('Jira returned a status with no column');
    await this.boards.moveCardFromExternal({
      boardId: conflict.boardId,
      jiraIssueKey: conflict.jiraIssueKey,
      columnId,
    });
  }

  /** Claim, outbox row and card move commit together, under the board lock. */
  private async keepBoardSync(conflict: SyncConflictLogEntity, userId: string): Promise<void> {
    const { id, boardId, cardId, jiraIssueKey } = conflict;
    const outcome = await this.boards.moveCardFromExternal({
      boardId,
      jiraIssueKey,
      columnId: conflict.boardColumnId,
      precondition: async (manager) => {
        const claimed = await manager.update(
          SyncConflictLogEntity,
          { id, resolvedAt: IsNull() },
          { resolution: 'boardsync', resolvedAt: new Date(), resolvedById: userId },
        );
        if (!claimed.affected) return false;
        await this.outbox.enqueue(manager, {
          operation: 'TRANSITION_ISSUE',
          boardId,
          cardId,
          actorId: userId,
          payload: {
            cardId,
            boardId,
            jiraIssueKey,
            fromColumnId: conflict.jiraColumnId,
            targetColumnId: conflict.boardColumnId,
            occurredAt: new Date().toISOString(),
            resolvesConflictId: id,
          },
        });
        return true;
      },
    });
    if (outcome === 'skipped') throw new ConflictException('The conflict is already resolved');
    this.worker.kick();
  }
}
