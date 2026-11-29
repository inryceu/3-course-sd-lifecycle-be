import { Logger } from '@nestjs/common';
import { Repository } from 'typeorm';
import { SyncOutboxEntity } from '../../../common/outbox/infrastructure/persistence/sync-outbox.entity';
import { OutboxAttemptContext, OutboxHandlerResult } from '../../../common/outbox/outbox-handler';
import { OutboxHandlerRegistry } from '../../../common/outbox/outbox-handler.registry';
import { AuthFacade } from '../../auth';
import { BoardsFacade } from '../../boards';
import {
  JiraClientError,
  JiraPersistenceError,
  JiraRateLimitedError,
  JiraServerError,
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
import { plainTextToAdf } from './helpers/plain-text-to-adf';
import { AddCommentResult, JiraComment, JiraGateway } from './jira-gateway.port';
import { JiraCommentSyncService } from './jira-comment-sync.service';

const BODY = plainTextToAdf('[BoardSync] Ada Lovelace: Looks good');

const CREATED: AddCommentResult = {
  id: 'jira-comment-1',
  self: 'https://example.test/rest/api/3/issue/10001/comment/20001',
  author: { accountId: 'bot', displayName: 'BoardSync', active: true },
  body: BODY,
  created: '2026-10-01T10:00:00.000Z',
  updated: '2026-10-01T10:00:00.000Z',
};

const jiraComment = (id: string, body = BODY): JiraComment => ({ ...CREATED, id, body });

interface SavedLog {
  direction: SyncDirection;
  status: SyncStatus;
  payload: Record<string, unknown>;
  errorMessage: string | null;
  mappingId: string | null;
}

type AuthorResult = { displayName: string } | null | Error;

const row = (over: Partial<SyncOutboxEntity> = {}, text = 'Looks good') =>
  ({
    id: 'outbox-1',
    operation: 'ADD_COMMENT',
    boardId: 'board-1',
    cardId: 'card-1',
    actorId: 'user-1',
    attempts: 0,
    payload: { commentId: 'comment-1', cardId: 'card-1', authorId: 'user-1', text },
    ...over,
  }) as SyncOutboxEntity;

const ctx = (over: Partial<OutboxAttemptContext> = {}): OutboxAttemptContext => ({
  attempt: 1,
  timeBudgetMs: 5000,
  deadline: Date.now() + 5000,
  ...over,
});

function setup(
  options: {
    link?: { id: string; jiraIssueKey: string } | null;
    author?: AuthorResult;
    addCommentError?: Error;
    existing?: JiraComment[];
    owned?: string[];
    logSaveError?: Error;
    markError?: Error;
  } = {},
) {
  const link =
    options.link === undefined ? { id: 'mapping-1', jiraIssueKey: 'KAN-1' } : options.link;
  const links = { findOne: jest.fn().mockResolvedValue(link) };
  const gateway = {
    addComment: jest.fn(),
    getComments: jest.fn().mockResolvedValue({
      comments: options.existing ?? [],
      startAt: 0,
      maxResults: 50,
      total: options.existing?.length ?? 0,
    }),
  } as unknown as jest.Mocked<JiraGateway>;
  if (options.addCommentError !== undefined) {
    gateway.addComment.mockRejectedValue(options.addCommentError);
  } else {
    gateway.addComment.mockResolvedValue(CREATED);
  }
  const author = options.author === undefined ? { displayName: 'Ada Lovelace' } : options.author;
  const auth = { getUserById: jest.fn() };
  if (author instanceof Error) {
    auth.getUserById.mockRejectedValue(author);
  } else {
    auth.getUserById.mockResolvedValue(
      author === null ? null : { id: 'user-1', email: 'a@x.test', displayName: author.displayName },
    );
  }
  const boards = {
    markCommentSynced: options.markError
      ? jest.fn().mockRejectedValue(options.markError)
      : jest.fn().mockResolvedValue(undefined),
  };
  const qb = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getExists: jest.fn().mockResolvedValue(false),
    getRawMany: jest.fn().mockResolvedValue((options.owned ?? []).map((id) => ({ id }))),
  };
  const logs = {
    save: options.logSaveError
      ? jest.fn().mockRejectedValue(options.logSaveError)
      : jest.fn().mockResolvedValue(undefined),
    createQueryBuilder: jest.fn().mockReturnValue(qb),
  };
  const registry = new OutboxHandlerRegistry();
  const service = new JiraCommentSyncService(
    registry,
    links as unknown as Repository<JiraIssueMappingEntity>,
    gateway,
    auth as unknown as AuthFacade,
    boards as unknown as BoardsFacade,
    logs as unknown as Repository<SyncLogEntity>,
  );
  return { service, registry, links, gateway, auth, boards, logs, qb };
}

const firstLog = (logs: { save: jest.Mock }): SavedLog => logs.save.mock.calls[0][0] as SavedLog;
const failed = (r: OutboxHandlerResult) => {
  if (r.status !== 'FAILED') throw new Error('expected a failure');
  return r;
};

describe('JiraCommentSyncService (ADD_COMMENT outbox handler)', () => {
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('registers itself for ADD_COMMENT', () => {
    const { service, registry } = setup();
    service.onModuleInit();
    expect(registry.get('ADD_COMMENT')).toBe(service);
  });

  it('posts the attributed ADF body once, marks the comment synced and logs success', async () => {
    const { service, links, gateway, boards, logs } = setup();

    const result = await service.handle(row(), ctx());

    expect(result).toEqual({ status: 'SENT', result: { jiraCommentId: 'jira-comment-1' } });
    expect(links.findOne).toHaveBeenCalledWith({
      where: { boardId: 'board-1', cardId: 'card-1' },
      select: { id: true, jiraIssueKey: true },
    });
    expect(gateway.addComment).toHaveBeenCalledWith({
      boardId: 'board-1',
      issueIdOrKey: 'KAN-1',
      body: BODY,
      timeBudgetMs: expect.any(Number),
    });
    expect(gateway.getComments).not.toHaveBeenCalled();
    expect(boards.markCommentSynced).toHaveBeenCalledWith('card-1', 'comment-1');
    expect(firstLog(logs)).toEqual({
      direction: SyncDirection.TO_JIRA,
      status: SyncStatus.SUCCESS,
      payload: {
        outboxId: 'outbox-1',
        attempt: 1,
        commentId: 'comment-1',
        cardId: 'card-1',
        issueKey: 'KAN-1',
        jiraCommentId: 'jira-comment-1',
        latencyMs: expect.any(Number),
      },
      errorMessage: null,
      mappingId: 'mapping-1',
    });
  });

  it('finishes an unlinked card without a Jira call or log', async () => {
    const { service, gateway, logs } = setup({ link: null });
    expect(await service.handle(row(), ctx())).toEqual({
      status: 'SENT',
      result: { outcome: 'unlinked' },
    });
    expect(gateway.addComment).not.toHaveBeenCalled();
    expect(logs.save).not.toHaveBeenCalled();
  });

  it.each<[string, AuthorResult]>([
    ['missing user', null],
    ['blank name', { displayName: '  ' }],
    ['failed lookup', new Error('auth down')],
  ])('uses Unknown user for a %s', async (_label, author) => {
    const { service, gateway } = setup({ author });
    await service.handle(row(), ctx());
    expect(gateway.addComment.mock.calls[0][0].body).toEqual(
      plainTextToAdf('[BoardSync] Unknown user: Looks good'),
    );
  });

  describe('retried rows (no duplicate Jira comments)', () => {
    it('takes a matching unowned Jira comment as the earlier attempt and does not post', async () => {
      const { service, gateway, boards, logs } = setup({
        existing: [jiraComment('other', plainTextToAdf('x')), jiraComment('landed')],
      });

      const result = await service.handle(row({ attempts: 1 }), ctx({ attempt: 2 }));

      expect(result).toEqual({
        status: 'SENT',
        result: { jiraCommentId: 'landed', outcome: 'already-posted' },
      });
      expect(gateway.getComments).toHaveBeenCalledWith(
        expect.objectContaining({ issueIdOrKey: 'KAN-1', orderBy: '-created', maxResults: 50 }),
      );
      expect(gateway.addComment).not.toHaveBeenCalled();
      expect(boards.markCommentSynced).toHaveBeenCalledWith('card-1', 'comment-1');
      expect(firstLog(logs).payload).toMatchObject({
        attempt: 2,
        outcome: 'already-posted',
        jiraCommentId: 'landed',
      });
    });

    it('posts when the only matching Jira comment is owned by another comment', async () => {
      const { service, gateway, qb } = setup({
        existing: [jiraComment('owned')],
        owned: ['owned'],
      });
      const result = await service.handle(row({ attempts: 2 }), ctx());
      expect(result).toMatchObject({ status: 'SENT', result: { jiraCommentId: 'jira-comment-1' } });
      expect(qb.where).toHaveBeenCalledWith('l.mappingId = :mappingId', { mappingId: 'mapping-1' });
      expect(gateway.addComment).toHaveBeenCalledTimes(1);
    });

    it('posts when no Jira comment has the same text', async () => {
      const { service, gateway, logs } = setup({
        existing: [jiraComment('c', plainTextToAdf('different'))],
      });
      await service.handle(row({ attempts: 1 }), ctx());
      expect(logs.createQueryBuilder).not.toHaveBeenCalled();
      expect(gateway.addComment).toHaveBeenCalledTimes(1);
    });
  });

  it.each<[string, Error, Record<string, unknown>]>([
    [
      'a 404 dead-letters as issue not found',
      new JiraClientError(404, 'gone'),
      { reason: 'issue not found', errorCode: 'jira_not_found', retryable: false },
    ],
    [
      'a missing scope dead-letters',
      new JiraClientError(403, 'missing_scope'),
      { reason: 'missing scope', errorCode: 'jira_forbidden', retryable: false },
    ],
    [
      'a plain 403 dead-letters as jira error',
      new JiraClientError(403, 'forbidden'),
      { reason: 'jira error', errorCode: 'jira_forbidden', retryable: false },
    ],
    [
      'a 400 dead-letters as rejected',
      new JiraClientError(400, 'bad'),
      { reason: 'jira error', errorCode: 'jira_rejected', retryable: false },
    ],
    [
      'a 5xx is retried',
      new JiraServerError(503, 1, 1),
      { reason: 'jira error', errorCode: 'jira_error', retryable: true },
    ],
    [
      'a persistence failure is retried',
      new JiraPersistenceError(1, 1),
      { reason: 'jira error', errorCode: 'jira_error', retryable: true },
    ],
    [
      'a reconnect-required connection is retried',
      new JiraUnauthorizedError('reconnect'),
      { reason: 'not connected', errorCode: 'not_connected', retryable: true },
    ],
    [
      'an exhausted gateway budget is retried',
      new JiraTimeBudgetExceededError(100, 1),
      { reason: 'deadline exceeded', errorCode: 'deadline_exceeded', retryable: true },
    ],
    [
      'a timeout after sending is retried with outcome unknown',
      new JiraTimeoutError(1, 1),
      {
        reason: 'deadline exceeded',
        errorCode: 'deadline_exceeded',
        retryable: true,
        outcome: 'unknown',
      },
    ],
    [
      'an unexpected error is retried as sync failed',
      new Error('boom'),
      { reason: 'sync failed', errorCode: 'sync_failed', retryable: true },
    ],
  ])('%s', async (_label, error, expected) => {
    const { service, boards, logs } = setup({ addCommentError: error });

    const result = failed(await service.handle(row(), ctx()));

    expect(result).toMatchObject({
      retryable: expected['retryable'],
      errorCode: expected['errorCode'],
    });
    expect(boards.markCommentSynced).not.toHaveBeenCalled();
    const log = firstLog(logs);
    expect(log.status).toBe(SyncStatus.FAILED);
    expect(log.errorMessage).toBe(error.message);
    expect(log.payload).toMatchObject({ ...expected, commentId: 'comment-1', issueKey: 'KAN-1' });
    expect(errorSpy).toHaveBeenCalled();
  });

  it('passes Retry-After of a rate-limited call to the worker', async () => {
    const { service } = setup({ addCommentError: new JiraRateLimitedError(20) });
    expect(failed(await service.handle(row(), ctx()))).toMatchObject({
      retryable: true,
      errorCode: 'rate_limited',
      delayMs: 20_000,
    });
  });

  it('dead-letters an invalid issue key without calling Jira', async () => {
    const { service, gateway } = setup({ link: { id: 'mapping-1', jiraIssueKey: 'bad key' } });
    expect(failed(await service.handle(row(), ctx()))).toMatchObject({
      retryable: false,
      errorCode: 'invalid_issue_key',
    });
    expect(gateway.addComment).not.toHaveBeenCalled();
  });

  it('does not call Jira when the attempt budget is exhausted', async () => {
    const { service, gateway, logs } = setup();
    const result = failed(await service.handle(row(), ctx({ deadline: Date.now() + 100 })));
    expect(result).toMatchObject({ retryable: true, errorCode: 'deadline_exceeded' });
    expect(gateway.addComment).not.toHaveBeenCalled();
    expect(firstLog(logs).payload).toMatchObject({ reason: 'deadline exceeded' });
  });

  it('still succeeds when marking the comment or writing the log fails', async () => {
    const { service } = setup({ markError: new Error('db'), logSaveError: new Error('db') });
    expect(await service.handle(row(), ctx())).toMatchObject({ status: 'SENT' });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('could not be marked synced'));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Could not write sync log'));
  });

  it('warns about a slow successful attempt', async () => {
    const { service, gateway } = setup();
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    gateway.addComment.mockImplementation(() => {
      clock.mockReturnValue(now + 6_000);
      return Promise.resolve(CREATED);
    });
    await service.handle(row(), ctx({ deadline: now + 5000 }));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('took 6000ms'));
  });
});
