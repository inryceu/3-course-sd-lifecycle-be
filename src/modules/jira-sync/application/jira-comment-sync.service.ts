import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SyncOutboxEntity } from '../../../common/outbox/infrastructure/persistence/sync-outbox.entity';
import {
  OutboxAttemptContext,
  OutboxHandler,
  OutboxHandlerResult,
} from '../../../common/outbox/outbox-handler';
import { OutboxHandlerRegistry } from '../../../common/outbox/outbox-handler.registry';
import { AUTH_FACADE, AuthFacade } from '../../auth';
import { BOARDS_FACADE, BoardsFacade } from '../../boards';
import {
  JiraClientError,
  JiraGatewayError,
  JiraRateLimitedError,
  JiraTimeBudgetExceededError,
  JiraTimeoutError,
  JiraUnauthorizedError,
} from '../domain/jira-gateway.errors';
import { JiraIssueMappingEntity } from '../infrastructure/persistence/jira-issue-mapping.entity';
import {
  SyncDirection,
  SyncLogEntity,
  SyncStatus,
} from '../infrastructure/persistence/sync-log.entity';
import { adfToPlainText } from './helpers/adf-to-plain-text';
import { plainTextToAdf } from './helpers/plain-text-to-adf';
import { JIRA_GATEWAY, JiraCommentBody, JiraGateway } from './jira-gateway.port';
import { rateLimited } from './jira-status-sync-outbox.handler';

const SLOW_ATTEMPT_MS = 5_000;
const MIN_CALL_BUDGET_MS = 250;
/** Newest Jira comments a retry compares against before it posts again. */
const DEDUP_WINDOW = 50;
const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,9}-\d+$/;
const UNKNOWN_AUTHOR = 'Unknown user';

type FailureReason =
  | 'invalid issue key'
  | 'issue not found'
  | 'missing scope'
  | 'not connected'
  | 'deadline exceeded'
  | 'jira error'
  | 'sync failed';

/** `ADD_COMMENT` payload, written by `CommentsService.create` in the comment's transaction. */
interface CommentPayload {
  commentId: string;
  cardId: string;
  authorId: string;
  text: string;
}

interface Failure {
  reason: FailureReason;
  result: Extract<OutboxHandlerResult, { status: 'FAILED' }>;
  extra: Record<string, unknown>;
}

class SyncFailure extends Error {
  constructor(
    readonly reason: FailureReason,
    message: string = reason,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'SyncFailure';
  }
}

/**
 * ADD_COMMENT outbox handler: mirrors one user comment to its card's Jira issue per attempt and
 * records the attempt. A retried row first looks for the comment an earlier attempt may have
 * created, so a POST that landed but was not answered is never posted twice.
 */
@Injectable()
export class JiraCommentSyncService implements OutboxHandler, OnModuleInit {
  readonly operation = 'ADD_COMMENT' as const;
  private readonly logger = new Logger(JiraCommentSyncService.name);

  constructor(
    private readonly registry: OutboxHandlerRegistry,
    @InjectRepository(JiraIssueMappingEntity)
    private readonly links: Repository<JiraIssueMappingEntity>,
    @Inject(JIRA_GATEWAY) private readonly gateway: JiraGateway,
    @Inject(AUTH_FACADE) private readonly auth: AuthFacade,
    @Inject(BOARDS_FACADE) private readonly boards: BoardsFacade,
    @InjectRepository(SyncLogEntity)
    private readonly logs: Repository<SyncLogEntity>,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(row: SyncOutboxEntity, ctx: OutboxAttemptContext): Promise<OutboxHandlerResult> {
    const startedAt = Date.now();
    const p = row.payload as unknown as CommentPayload;
    const link = await this.links.findOne({
      where: { boardId: row.boardId, cardId: row.cardId },
      select: { id: true, jiraIssueKey: true },
    });
    if (link === null) {
      this.logger.debug(`Skipping Jira comment sync for unlinked card ${row.cardId}`);
      return { status: 'SENT', result: { outcome: 'unlinked' } };
    }

    const issueKey = link.jiraIssueKey;
    const base = {
      outboxId: row.id,
      attempt: ctx.attempt,
      commentId: p.commentId,
      cardId: row.cardId,
      issueKey,
    };
    let result: OutboxHandlerResult;
    let status: SyncStatus;
    let payload: Record<string, unknown>;
    let errorMessage: string | null = null;

    try {
      const posted = await this.mirror(row, ctx, p, issueKey, link.id);
      try {
        await this.boards.markCommentSynced(row.cardId, p.commentId);
      } catch (error) {
        this.logger.error(
          `Jira comment ${posted.id} was posted for ${issueKey}, but local comment ${p.commentId} could not be marked synced: ${this.message(error)}`,
        );
      }
      const outcome = posted.earlier ? { outcome: 'already-posted' } : {};
      result = { status: 'SENT', result: { jiraCommentId: posted.id, ...outcome } };
      status = SyncStatus.SUCCESS;
      payload = { ...base, jiraCommentId: posted.id, ...outcome };
    } catch (error) {
      const failure = this.failureFrom(error);
      result = failure.result;
      status = SyncStatus.FAILED;
      errorMessage = failure.result.error;
      payload = {
        ...base,
        reason: failure.reason,
        errorCode: failure.result.errorCode,
        retryable: failure.result.retryable,
        ...failure.extra,
      };
    }

    const latencyMs = Math.max(0, Date.now() - startedAt);
    this.logAttempt(status, { ...payload, latencyMs }, row.boardId, errorMessage);
    try {
      await this.logs.save({
        direction: SyncDirection.TO_JIRA,
        status,
        payload: { ...payload, latencyMs },
        errorMessage,
        mappingId: link.id,
      });
    } catch (error) {
      this.logger.warn(`Could not write sync log for outbox ${row.id}: ${this.message(error)}`);
    }
    return result;
  }

  private async mirror(
    row: SyncOutboxEntity,
    ctx: OutboxAttemptContext,
    p: CommentPayload,
    issueKey: string,
    mappingId: string,
  ): Promise<{ id: string; earlier: boolean }> {
    if (!ISSUE_KEY_PATTERN.test(issueKey)) {
      throw new SyncFailure('invalid issue key', `"${issueKey}" is not a Jira issue key`);
    }
    const displayName = await this.resolveAuthor(p.authorId, p.commentId);
    const body = plainTextToAdf(`[BoardSync] ${displayName}: ${p.text}`);

    // Only a retried row can follow a POST that Jira applied without answering. An Admin requeue
    // resets `attempts`, so an earlier attempt is also read from this row's sync-log entries.
    if (row.attempts > 0 || (await this.hadAttempt(row.id, mappingId))) {
      const earlier = await this.findEarlier(row.boardId, issueKey, mappingId, body, ctx);
      if (earlier !== null) return { id: earlier, earlier: true };
    }

    try {
      const created = await this.gateway.addComment({
        boardId: row.boardId,
        issueIdOrKey: issueKey,
        body,
        timeBudgetMs: this.budget(ctx),
      });
      return { id: created.id, earlier: false };
    } catch (error) {
      // The POST was sent and aborted: Jira may have stored it; the retry looks before posting.
      if (error instanceof JiraTimeoutError) {
        throw new SyncFailure('deadline exceeded', error.message, { outcome: 'unknown' });
      }
      throw error;
    }
  }

  private hadAttempt(outboxId: string, mappingId: string): Promise<boolean> {
    return this.logs
      .createQueryBuilder('l')
      .where('l.mappingId = :mappingId', { mappingId })
      .andWhere(`l.payload ->> 'outboxId' = :outboxId`, { outboxId })
      .getExists();
  }

  /**
   * The newest Jira comment with the same text that no other BoardSync comment already owns
   * (`jiraCommentId` in a success log of this mapping), or null.
   */
  private async findEarlier(
    boardId: string,
    issueKey: string,
    mappingId: string,
    body: JiraCommentBody,
    ctx: OutboxAttemptContext,
  ): Promise<string | null> {
    const page = await this.gateway.getComments({
      boardId,
      issueIdOrKey: issueKey,
      orderBy: '-created',
      maxResults: DEDUP_WINDOW,
      timeBudgetMs: this.budget(ctx),
    });
    const text = adfToPlainText(body);
    const same = page.comments.filter((c) => adfToPlainText(c.body) === text).map((c) => c.id);
    if (same.length === 0) return null;

    const owned = await this.logs
      .createQueryBuilder('l')
      .select(`l.payload ->> 'jiraCommentId'`, 'id')
      .where('l.mappingId = :mappingId', { mappingId })
      .andWhere('l.status = :status', { status: SyncStatus.SUCCESS })
      .andWhere(`l.payload ->> 'jiraCommentId' IN (:...ids)`, { ids: same })
      .getRawMany<{ id: string }>();
    const taken = new Set(owned.map((o) => o.id));
    return same.find((id) => !taken.has(id)) ?? null;
  }

  private logAttempt(
    status: SyncStatus,
    payload: Record<string, unknown>,
    boardId: string,
    errorMessage: string | null,
  ): void {
    const target = String(payload['issueKey']);
    const latencyMs = Number(payload['latencyMs']);
    if (status === SyncStatus.FAILED) {
      const what = payload['outcome'] === 'unknown' ? 'outcome unknown' : 'failed';
      this.logger.error(
        `Jira comment sync ${what} for ${target} on board ${boardId}: ${String(payload['reason'])}`,
        errorMessage ?? undefined,
      );
    } else if (latencyMs > SLOW_ATTEMPT_MS) {
      this.logger.warn(`Jira comment sync for ${target} on board ${boardId} took ${latencyMs}ms`);
    } else {
      this.logger.log(
        `Jira comment sync for ${target} on board ${boardId} completed in ${latencyMs}ms`,
      );
    }
  }

  private async resolveAuthor(authorId: string, commentId: string): Promise<string> {
    try {
      const user = await this.auth.getUserById(authorId);
      const displayName = user?.displayName.trim();
      return displayName ? displayName : UNKNOWN_AUTHOR;
    } catch (error) {
      this.logger.warn(
        `Failed to resolve author ${authorId} for comment ${commentId}: ${this.message(error)}`,
      );
      return UNKNOWN_AUTHOR;
    }
  }

  private budget(ctx: OutboxAttemptContext): number {
    const remaining = Math.min(ctx.deadline - Date.now(), ctx.timeBudgetMs);
    if (remaining < MIN_CALL_BUDGET_MS) {
      throw new SyncFailure('deadline exceeded', 'The attempt time budget is exhausted');
    }
    return remaining;
  }

  private failureFrom(error: unknown): Failure {
    const message = this.message(error);
    const fail = (
      reason: FailureReason,
      errorCode: string,
      retryable: boolean,
      extra: Record<string, unknown> = {},
    ): Failure => ({
      reason,
      result: { status: 'FAILED', retryable, errorCode, error: message },
      extra,
    });

    if (error instanceof SyncFailure) {
      return error.reason === 'invalid issue key'
        ? fail(error.reason, 'invalid_issue_key', false)
        : fail(error.reason, 'deadline_exceeded', true, error.extra);
    }
    if (error instanceof JiraRateLimitedError) {
      const result = rateLimited(error) as Failure['result'];
      return { reason: 'jira error', result, extra: {} };
    }
    if (error instanceof JiraClientError) {
      if (error.status === 404) return fail('issue not found', 'jira_not_found', false);
      if (error.status === 403 && error.providerError === 'missing_scope') {
        return fail('missing scope', 'jira_forbidden', false);
      }
      const codes: Record<number, string> = { 401: 'jira_unauthorized', 403: 'jira_forbidden' };
      return fail('jira error', codes[error.status] ?? 'jira_rejected', false);
    }
    if (error instanceof JiraUnauthorizedError) {
      return fail('not connected', 'not_connected', true);
    }
    if (error instanceof JiraTimeBudgetExceededError || error instanceof JiraTimeoutError) {
      return fail('deadline exceeded', 'deadline_exceeded', true);
    }
    if (error instanceof JiraGatewayError) {
      return fail('jira error', 'jira_error', true);
    }
    return fail('sync failed', 'sync_failed', true);
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
