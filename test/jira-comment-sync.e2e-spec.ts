import { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { createEvent } from '../src/common/events';
import { OUTBOX_CLOCK, OUTBOX_CONFIG, loadOutboxConfig } from '../src/common/outbox/outbox.config';
import { OutboxService } from '../src/common/outbox/outbox.service';
import { OutboxWorker } from '../src/common/outbox/outbox.worker';
import { BoardEntity } from '../src/modules/boards/infrastructure/persistence/board.entity';
import { CommentsService } from '../src/modules/boards/application/comments.service';
import { CardEntity } from '../src/modules/boards/infrastructure/persistence/card.entity';
import {
  AddCommentInput,
  AddCommentResult,
  GetCommentsInput,
  GetCommentsResult,
  JIRA_GATEWAY,
  JiraComment,
} from '../src/modules/jira-sync/application/jira-gateway.port';
import { plainTextToAdf } from '../src/modules/jira-sync/application/helpers/plain-text-to-adf';
import {
  JiraClientError,
  JiraServerError,
  JiraTimeoutError,
} from '../src/modules/jira-sync/domain/jira-gateway.errors';
import { JiraIssueMappingEntity } from '../src/modules/jira-sync/infrastructure/persistence/jira-issue-mapping.entity';
import {
  SyncDirection,
  SyncLogEntity,
  SyncStatus,
} from '../src/modules/jira-sync/infrastructure/persistence/sync-log.entity';
import {
  BoardBody,
  bearer,
  CardBody,
  createBoard,
  createCard,
  PREFIX,
  registerUser,
  TestUser,
} from './helpers';

const ADMIN_NAME = 'comment-sync-admin';

interface CommentView {
  id: string;
  text: string;
  syncedToJira: boolean;
}

interface OutboxRow {
  id: string;
  operation: string;
  status: string;
  attempts: number;
  error_code: string | null;
  payload: { commentId?: string; text?: string };
}

/**
 * Jira stand-in that keeps the comments it stored. `failNext` fails the next calls without storing;
 * `landThenTimeout` stores the comment and then answers with a timeout (Jira applied the POST, the
 * client never saw the answer).
 */
class FakeJira {
  readonly addCommentCalls: AddCommentInput[] = [];
  readonly getCommentsCalls: GetCommentsInput[] = [];
  readonly stored = new Map<string, JiraComment[]>();
  failWith: Error | null = null;
  landThenTimeout = false;
  private nextId = 1;

  reset(): void {
    this.addCommentCalls.length = 0;
    this.getCommentsCalls.length = 0;
    this.failWith = null;
    this.landThenTimeout = false;
  }

  bodiesOn(issueKey: string): unknown[] {
    return (this.stored.get(issueKey) ?? []).map((c) => c.body);
  }

  addComment(input: AddCommentInput): Promise<AddCommentResult> {
    this.addCommentCalls.push(input);
    if (this.failWith) return Promise.reject(this.failWith);
    const id = String(20_000 + this.nextId++);
    const comment: JiraComment = {
      id,
      author: { accountId: 'bot', displayName: 'BoardSync', active: true },
      body: input.body,
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
    };
    const list = this.stored.get(input.issueIdOrKey) ?? [];
    list.push(comment);
    this.stored.set(input.issueIdOrKey, list);
    if (this.landThenTimeout) return Promise.reject(new JiraTimeoutError(1, 1));
    return Promise.resolve({ ...comment, self: `https://example.test/comment/${id}` });
  }

  getComments(input: GetCommentsInput): Promise<GetCommentsResult> {
    this.getCommentsCalls.push(input);
    const all = [...(this.stored.get(input.issueIdOrKey) ?? [])].reverse();
    const comments = all.slice(0, input.maxResults ?? 50);
    return Promise.resolve({
      comments,
      startAt: 0,
      maxResults: comments.length,
      total: all.length,
    });
  }
}

interface LinkedCard {
  board: BoardBody;
  card: CardBody;
  issueKey: string;
  mappingId: string;
}

describe('Jira comment sync through the outbox (e2e)', () => {
  let app: INestApplication;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let dataSource: DataSource;
  let emitter: EventEmitter2;
  let worker: OutboxWorker;
  let admin: TestUser;
  let member: TestUser;
  let issueCounter = 0;
  let clock = Date.now();
  const jira = new FakeJira();

  /** Time passes (past any backoff), then the worker runs every due row. */
  const step = async (ms = 60_000) => {
    clock += ms;
    await worker.drain();
  };

  const postComment = (user: TestUser, cardId: string, text: string) =>
    request(server).post(`${PREFIX}/cards/${cardId}/comments`).set(bearer(user)).send({ text });

  const logsFor = async (cardId: string): Promise<SyncLogEntity[]> => {
    const rows = await dataSource.getRepository(SyncLogEntity).find({
      order: { createdAt: 'ASC' },
    });
    return rows.filter((row) => (row.payload as { cardId?: string } | null)?.cardId === cardId);
  };

  const outboxFor = (cardId: string): Promise<OutboxRow[]> =>
    dataSource.query(
      `SELECT id, operation, status, attempts, error_code, payload FROM sync_outbox
        WHERE card_id = $1 ORDER BY sequence`,
      [cardId],
    );

  const syncedFlag = async (cardId: string, commentId: string): Promise<boolean | undefined> => {
    const response = await request(server)
      .get(`${PREFIX}/cards/${cardId}/comments`)
      .set(bearer(admin))
      .expect(200);
    const items = (response.body as { items: CommentView[] }).items;
    return items.find((item) => item.id === commentId)?.syncedToJira;
  };

  const body = (text: string, name = ADMIN_NAME) => plainTextToAdf(`[BoardSync] ${name}: ${text}`);

  const linkedCard = async (): Promise<LinkedCard> => {
    const board = await createBoard(app, admin, 'Jira comment sync');
    await dataSource.getRepository(BoardEntity).update(board.id, { jiraProjectKey: 'KAN' });
    const card = await createCard(app, admin, board.columns[0].id, 'Linked card');
    const issueKey = `KAN-${++issueCounter}`;
    await dataSource.getRepository(CardEntity).update(card.id, { jiraIssueKey: issueKey });
    const mapping = await dataSource.getRepository(JiraIssueMappingEntity).save({
      boardId: board.id,
      cardId: card.id,
      jiraIssueKey: issueKey,
      jiraIssueId: String(10_000 + issueCounter),
      jiraProjectKey: 'KAN',
      createdById: admin.id,
    });
    return { board, card, issueKey, mappingId: mapping.id };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(JIRA_GATEWAY)
      .useValue(jira)
      .overrideProvider(OUTBOX_CONFIG)
      .useValue({ ...loadOutboxConfig(), pollIntervalSeconds: 0 })
      .overrideProvider(OUTBOX_CLOCK)
      .useValue({ now: () => new Date(clock) })
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    server = app.getHttpServer();
    dataSource = app.get(DataSource);
    emitter = app.get(EventEmitter2);
    worker = app.get(OutboxWorker);
    admin = await registerUser(app, ADMIN_NAME);
    member = await registerUser(app, 'comment-sync-member');
  });

  beforeEach(() => jira.reset());

  afterAll(() => app.close());

  it('queues the comment in the request and mirrors it once from the outbox', async () => {
    const { card, issueKey, mappingId } = await linkedCard();
    const text = 'Please mirror this comment';

    const response = await postComment(admin, card.id, text).expect(201);
    const commentId = (response.body as CommentView).id;
    expect((response.body as CommentView).syncedToJira).toBe(false);

    // The request made no Jira call; the intent is durable.
    expect(jira.addCommentCalls).toHaveLength(0);
    const [queued] = await outboxFor(card.id);
    expect(queued).toMatchObject({ operation: 'ADD_COMMENT', status: 'PENDING' });
    expect(queued.payload).toMatchObject({ commentId, text });

    await step(0);

    expect(jira.addCommentCalls).toHaveLength(1);
    expect(jira.addCommentCalls[0]).toMatchObject({
      boardId: card.boardId,
      issueIdOrKey: issueKey,
    });
    expect(jira.addCommentCalls[0].body).toEqual(body(text));
    expect(jira.getCommentsCalls).toHaveLength(0);
    expect((await outboxFor(card.id))[0].status).toBe('SENT');
    const [log] = await logsFor(card.id);
    expect(log).toMatchObject({
      direction: SyncDirection.TO_JIRA,
      status: SyncStatus.SUCCESS,
      mappingId,
      errorMessage: null,
      payload: {
        outboxId: queued.id,
        attempt: 1,
        commentId,
        cardId: card.id,
        issueKey,
        jiraCommentId: expect.any(String),
        latencyMs: expect.any(Number),
      },
    });
    expect(await syncedFlag(card.id, commentId)).toBe(true);
  });

  it('keeps comments through a Jira outage and posts each exactly once, in order', async () => {
    const { card, issueKey } = await linkedCard();
    jira.failWith = new JiraServerError(503, 1, 1);

    const first = (await postComment(admin, card.id, 'first').expect(201)).body as CommentView;
    const second = (await postComment(admin, card.id, 'second').expect(201)).body as CommentView;
    await step(0);

    let rows = await outboxFor(card.id);
    expect(rows.map((r) => [r.status, r.payload.commentId])).toEqual([
      ['PENDING', first.id],
      ['PENDING', second.id],
    ]);
    expect(rows[0].attempts).toBe(1);
    const [failed] = await logsFor(card.id);
    expect(failed).toMatchObject({
      status: SyncStatus.FAILED,
      payload: { commentId: first.id, reason: 'jira error', retryable: true },
    });
    expect(await syncedFlag(card.id, first.id)).toBe(false);

    await step();
    await step();
    rows = await outboxFor(card.id);
    expect(rows.every((r) => r.status === 'PENDING')).toBe(true);

    jira.failWith = null;
    await step();

    expect(jira.bodiesOn(issueKey)).toEqual([body('first'), body('second')]);
    rows = await outboxFor(card.id);
    expect(rows.map((r) => r.status)).toEqual(['SENT', 'SENT']);
    expect(await syncedFlag(card.id, first.id)).toBe(true);
    expect(await syncedFlag(card.id, second.id)).toBe(true);
  });

  it('does not post a second Jira comment when the timed-out attempt had landed', async () => {
    const { card, issueKey } = await linkedCard();
    jira.landThenTimeout = true;
    const comment = (await postComment(admin, card.id, 'landed').expect(201)).body as CommentView;
    await step(0);

    const [unknown] = await logsFor(card.id);
    expect(unknown).toMatchObject({
      status: SyncStatus.FAILED,
      payload: { reason: 'deadline exceeded', outcome: 'unknown' },
    });
    expect((await outboxFor(card.id))[0].status).toBe('PENDING');

    jira.landThenTimeout = false;
    await step();

    expect(jira.addCommentCalls).toHaveLength(1);
    expect(jira.bodiesOn(issueKey)).toEqual([body('landed')]);
    expect((await outboxFor(card.id))[0].status).toBe('SENT');
    const logs = await logsFor(card.id);
    expect(logs[1]).toMatchObject({
      status: SyncStatus.SUCCESS,
      payload: { attempt: 2, outcome: 'already-posted', jiraCommentId: expect.any(String) },
    });
    expect(await syncedFlag(card.id, comment.id)).toBe(true);
  });

  it('does not post a second copy when an Admin requeues a dead row whose POST had landed', async () => {
    const { card, issueKey } = await linkedCard();
    jira.landThenTimeout = true;
    await postComment(admin, card.id, 'landed then dead').expect(201);
    await step(0);

    const [row] = await outboxFor(card.id);
    await dataSource.query(
      `UPDATE sync_outbox SET status = 'DEAD', dead_at = now(), locked_at = NULL, locked_by = NULL
        WHERE id = $1`,
      [row.id],
    );
    await app.get(OutboxService).requeue(row.id, new Date(clock));
    expect((await outboxFor(card.id))[0]).toMatchObject({ status: 'PENDING', attempts: 0 });

    jira.landThenTimeout = false;
    await step();

    expect(jira.bodiesOn(issueKey)).toEqual([body('landed then dead')]);
    expect((await outboxFor(card.id))[0].status).toBe('SENT');
  });

  it('saves no comment when its outbox row cannot be written (one transaction)', async () => {
    const { card } = await linkedCard();
    const spy = jest
      .spyOn(app.get(OutboxService), 'enqueue')
      .mockRejectedValueOnce(new Error('outbox down'));

    await expect(app.get(CommentsService).create(admin.id, card.id, 'atomic')).rejects.toThrow(
      'outbox down',
    );
    spy.mockRestore();

    const response = await request(server)
      .get(`${PREFIX}/cards/${card.id}/comments`)
      .set(bearer(admin))
      .expect(200);
    expect((response.body as { items: CommentView[] }).items).toHaveLength(0);
    await expect(outboxFor(card.id)).resolves.toHaveLength(0);
  });

  it('posts a repeated text again when the earlier Jira comment belongs to another comment', async () => {
    const { card, issueKey } = await linkedCard();
    await postComment(admin, card.id, 'same').expect(201);
    await step(0);

    jira.failWith = new JiraServerError(503, 1, 1);
    await postComment(admin, card.id, 'same').expect(201);
    await step(0);
    jira.failWith = null;
    await step();

    expect(jira.getCommentsCalls).toHaveLength(1);
    expect(jira.bodiesOn(issueKey)).toEqual([body('same'), body('same')]);
  });

  it('dead-letters a comment whose issue is gone and notifies the Admin and the author', async () => {
    const { board, card } = await linkedCard();
    await request(server)
      .post(`${PREFIX}/boards/${board.id}/members`)
      .set(bearer(admin))
      .send({ email: member.email, role: 'MEMBER' })
      .expect(201);
    jira.failWith = new JiraClientError(404, 'Issue does not exist');

    await postComment(member, card.id, 'lost issue').expect(201);
    await step(0);

    const [row] = await outboxFor(card.id);
    expect(row).toMatchObject({ status: 'DEAD', error_code: 'jira_not_found' });
    const [log] = await logsFor(card.id);
    expect(log.payload).toMatchObject({ reason: 'issue not found', retryable: false });
    for (const user of [admin, member]) {
      const inbox = (
        (await request(server).get(`${PREFIX}/notifications`).set(bearer(user)).expect(200))
          .body as { items: Array<{ type: string; payload: Record<string, unknown> }> }
      ).items.filter((n) => n.type === 'jira.sync.failed' && n.payload['outboxId'] === row.id);
      expect(inbox).toHaveLength(1);
      expect(inbox[0].payload).toMatchObject({ operation: 'ADD_COMMENT', cardId: card.id });
    }
  });

  it('does not queue a Jira-originated comment event', async () => {
    const { board, card } = await linkedCard();

    emitter.emit(
      'card.commented',
      createEvent('card.commented', {
        boardId: board.id,
        origin: 'jira',
        payload: {
          id: 'jira-origin-comment',
          cardId: card.id,
          authorId: admin.id,
          text: 'From Jira',
          syncedToJira: true,
          createdAt: new Date().toISOString(),
        },
      }),
    );
    await step(0);

    expect(jira.addCommentCalls).toHaveLength(0);
    await expect(outboxFor(card.id)).resolves.toHaveLength(0);
    await expect(logsFor(card.id)).resolves.toHaveLength(0);
  });

  it('does not queue a comment on an unmapped card', async () => {
    const board = await createBoard(app, admin, 'Unmapped comment sync');
    const card = await createCard(app, admin, board.columns[0].id, 'Unmapped card');

    await postComment(admin, card.id, 'No Jira issue').expect(201);
    await step(0);

    expect(jira.addCommentCalls).toHaveLength(0);
    await expect(outboxFor(card.id)).resolves.toHaveLength(0);
    await expect(logsFor(card.id)).resolves.toHaveLength(0);
  });
});
