import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { loadOutboxConfig, OUTBOX_CLOCK, OUTBOX_CONFIG } from '@common/outbox/outbox.config';
import { OutboxWorker } from '@common/outbox/outbox.worker';
import { JIRA_GATEWAY_OPTIONS } from '@/modules/jira-sync/infrastructure/jira-gateway.http-client';
import { JiraConnectionEntity } from '@/modules/jira-sync/infrastructure/persistence/jira-connection.entity';
import { SyncLogEntity } from '@/modules/jira-sync/infrastructure/persistence/sync-log.entity';
import { JiraStub, RecordedCall } from './support/jira-stub';
import {
  ALL_STATUSES,
  DOING,
  makeTransition,
  moveCard,
  MutableClock,
  outboxRows,
  TODO,
  transitionPosts,
} from './support/fixtures';
import { SeedContext, seedBoard, seedCard, waitFor } from './support/seed';
import { bearer, BoardBody, PREFIX, registerUser, TestUser } from '../../helpers';

const CLOUD_ID = 'cloud-http-errors-test';
const PROJECT_KEY = 'ERR';
/** Per-request timeout of the gateway under test; the stub's `delay` mode goes beyond it. */
const REQUEST_TIMEOUT_MS = 400;

const outboxConfig = loadOutboxConfig();

const issueReads = (c: RecordedCall) => c.method === 'GET' && /\/issue\/[^/]+$/.test(c.path);
const transitionWrites = (c: RecordedCall) =>
  c.method === 'POST' && c.path.endsWith('/transitions');
const tokenEndpoint = (c: { path: string }) => c.path === '/oauth/token';

/**
 * How the real gateway and the outbox react to what Jira answers on the wire: 429 + Retry-After,
 * 5xx, a rejected refresh token, a timeout and an outage that outlives the retry budget. Uses
 * the stub's `status` / `delay` / `down` modes and the injected outbox clock; no real waiting
 * beyond the stub's own Retry-After and backoff of about a second.
 */
describe('jira-sync HTTP error handling (component, real gateway + stub)', () => {
  const stub = new JiraStub({ baseUrl: '', cloudId: CLOUD_ID });
  const clock = new MutableClock();
  let app: INestApplication;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let dataSource: DataSource;
  let worker: OutboxWorker;
  let admin: TestUser;
  let counter = 0;

  const ctx: SeedContext = {
    get app() {
      return app;
    },
    get server() {
      return server;
    },
    get dataSource() {
      return dataSource;
    },
    get stub() {
      return stub;
    },
    get admin() {
      return admin;
    },
  };

  /** A board with one linked card in the first column; moving it to column 2 targets DOING. */
  const movableCard = async () => {
    const seeded = await seedBoard(ctx, `Errors board ${++counter}`, PROJECT_KEY, ALL_STATUSES);
    const board: BoardBody = seeded.board;
    const issueKey = `${PROJECT_KEY}-${counter}`;
    const { card } = await seedCard(
      ctx,
      seeded,
      board.columns[0].id,
      `Errors card ${counter}`,
      issueKey,
      String(50000 + counter),
      TODO,
      ALL_STATUSES.map(makeTransition),
    );
    return { board, card, issueKey };
  };

  const onlyRow = async (boardId: string) => {
    const rows = await outboxRows(dataSource, boardId);
    expect(rows).toHaveLength(1);
    return rows[0];
  };

  beforeAll(async () => {
    await stub.start();
    process.env.JIRA_AUTH_BASE_URL = stub.url;
    process.env.JIRA_API_BASE_URL = stub.url;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OUTBOX_CONFIG)
      .useValue({ ...outboxConfig, pollIntervalSeconds: 0, batchSize: 1, concurrency: 1 })
      .overrideProvider(OUTBOX_CLOCK)
      .useValue(clock)
      .overrideProvider(JIRA_GATEWAY_OPTIONS)
      .useValue({ timeoutMs: REQUEST_TIMEOUT_MS })
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.init();

    server = app.getHttpServer();
    dataSource = app.get(DataSource);
    worker = app.get(OutboxWorker);
    admin = await registerUser(app, 'errors-admin');
  });

  afterAll(async () => {
    await worker.stop();
    await app.close();
    await stub.stop();
    delete process.env.JIRA_AUTH_BASE_URL;
    delete process.env.JIRA_API_BASE_URL;
  });

  beforeEach(() => {
    stub.reset();
    clock.reset();
  });

  it('429 with Retry-After: the gateway waits once, then the outbox reschedules the row', async () => {
    const { board, card, issueKey } = await movableCard();
    stub.clearCalls();
    stub.setStatus(429, { headers: { 'Retry-After': '1' }, when: issueReads });

    await moveCard(server, admin, card.id, board.columns[1].id);
    await worker.drain();

    const reads = stub.findCalls(issueReads);
    expect(reads).toHaveLength(2);
    expect(reads[1].receivedAt - reads[0].receivedAt).toBeGreaterThanOrEqual(900);
    expect(transitionPosts(stub)).toHaveLength(0);

    const waiting = await onlyRow(board.id);
    expect(waiting.status).toBe('PENDING');
    expect(waiting.attempts).toBe(1);
    expect(waiting.availableAt.getTime()).toBeGreaterThan(clock.now().getTime());

    // Jira recovers, but the row is not due yet: nothing is sent early.
    stub.setMode('normal');
    await worker.drain();
    expect(transitionPosts(stub)).toHaveLength(0);

    clock.advance(outboxConfig.maxDelayMs);
    await worker.drain();

    expect((await onlyRow(board.id)).status).toBe('SENT');
    expect(transitionPosts(stub)).toHaveLength(1);
    expect(stub.issues.get(issueKey)?.status.id).toBe(DOING.id);
  });

  it('5xx on a read is retried inside the same attempt and the move still goes out once', async () => {
    const { board, card, issueKey } = await movableCard();
    stub.clearCalls();
    stub.setStatus(503, { times: 1, when: issueReads });

    await moveCard(server, admin, card.id, board.columns[1].id);
    await worker.drain();

    expect(stub.findCalls(issueReads)).toHaveLength(2);
    expect((await onlyRow(board.id)).status).toBe('SENT');
    expect(transitionPosts(stub)).toHaveLength(1);
    expect(stub.issues.get(issueKey)?.status.id).toBe(DOING.id);
  });

  it('5xx on the transition POST is not resent blindly; the next attempt delivers it', async () => {
    const { board, card, issueKey } = await movableCard();
    stub.clearCalls();
    stub.setStatus(503, { when: transitionWrites });

    await moveCard(server, admin, card.id, board.columns[1].id);
    await worker.drain();

    expect(transitionPosts(stub)).toHaveLength(1);
    const failed = await onlyRow(board.id);
    expect(failed.status).toBe('PENDING');
    expect(failed.attempts).toBe(1);
    expect(stub.issues.get(issueKey)?.status.id).toBe(TODO.id);

    stub.setMode('normal');
    clock.advance(outboxConfig.maxDelayMs);
    await worker.drain();

    expect((await onlyRow(board.id)).status).toBe('SENT');
    expect(transitionPosts(stub)).toHaveLength(2);
    expect(stub.issues.get(issueKey)?.status.id).toBe(DOING.id);
  });

  it('refresh token rejected -> no call reaches Jira and the connection requires reconnect', async () => {
    const { board, card } = await movableCard();
    const status = () =>
      request(server)
        .get(`${PREFIX}/jira/connection`)
        .query({ boardId: board.id })
        .set(bearer(admin))
        .expect(200);
    expect((await status()).body).toHaveProperty('requiresReconnect', false);

    // The access token ran out and Atlassian no longer accepts the refresh token.
    const connections = dataSource.getRepository(JiraConnectionEntity);
    await connections.update({ boardId: board.id }, { expiresAt: new Date(Date.now() - 1000) });
    stub.clearCalls();
    stub.setStatus(401, { body: { error: 'invalid_grant' }, when: tokenEndpoint });

    await moveCard(server, admin, card.id, board.columns[1].id);
    await worker.drain();

    expect(stub.findCalls().every((c) => tokenEndpoint(c))).toBe(true);
    expect(stub.findCalls(tokenEndpoint)).toHaveLength(1);
    const waiting = await onlyRow(board.id);
    expect(waiting.status).toBe('PENDING');
    expect(waiting.attempts).toBe(1);
    expect((await status()).body).toHaveProperty('requiresReconnect', true);
  });

  it('timeout on the transition POST -> outcome unknown; the retry re-reads and does not resend', async () => {
    const { board, card, issueKey } = await movableCard();
    stub.clearCalls();
    // Jira applies the transition after the client gave up (the worst case for a blind resend).
    stub.setDelay(REQUEST_TIMEOUT_MS * 4, { when: transitionWrites });

    await moveCard(server, admin, card.id, board.columns[1].id);
    await worker.drain();

    const failed = await onlyRow(board.id);
    expect(failed.status).toBe('PENDING');
    expect(failed.attempts).toBe(1);
    expect(failed.errorCode).toBe('deadline_exceeded');
    const logs = await dataSource.getRepository(SyncLogEntity).find({
      where: { mapping: { cardId: card.id } },
    });
    expect(logs.map((l) => l.payload)).toContainEqual(
      expect.objectContaining({ outcome: 'unknown', issueKey }),
    );

    await waitFor(() => stub.issues.get(issueKey)?.status.id === DOING.id, 5000);
    stub.setMode('normal');
    clock.advance(outboxConfig.maxDelayMs);
    await worker.drain();

    const sent = await onlyRow(board.id);
    expect(sent.status).toBe('SENT');
    expect(sent.result).toHaveProperty('outcome', 'no-op');
    expect(transitionPosts(stub)).toHaveLength(1);
  });

  it('a 400 from the transition POST is permanent: the row is dead-lettered at once', async () => {
    const { board, card } = await movableCard();
    stub.clearCalls();
    stub.setStatus(400, { when: transitionWrites });

    await moveCard(server, admin, card.id, board.columns[1].id);
    await worker.drain();

    const dead = await onlyRow(board.id);
    expect(dead.status).toBe('DEAD');
    expect(dead.errorCode).toBe('transition_rejected');
    expect(transitionPosts(stub)).toHaveLength(1);
  });

  it('an outage that outlives the retry budget dead-letters the row and lists it for the admin', async () => {
    const { board, card } = await movableCard();
    stub.setMode('down');

    await moveCard(server, admin, card.id, board.columns[1].id);
    await worker.drain();
    expect((await onlyRow(board.id)).status).toBe('PENDING');

    // Still inside the budget (24 h by default, minus a minute): the row keeps being retried.
    // The age is measured from the row's DB timestamp, hence the one-minute margins.
    clock.advance(outboxConfig.maxAgeMs - 60_000);
    await worker.drain();
    const retrying = await onlyRow(board.id);
    expect(retrying.status).toBe('PENDING');
    expect(retrying.attempts).toBe(2);

    // Past the budget: the next failure is final.
    clock.advance(120_000);
    await worker.drain();

    const dead = await onlyRow(board.id);
    expect(dead.status).toBe('DEAD');
    expect(dead.errorCode).toBe('attempts_exhausted');

    const listed = await request(server)
      .get(`${PREFIX}/jira/sync/outbox`)
      .query({ boardId: board.id })
      .set(bearer(admin))
      .expect(200);
    const items = listed.body.items as Array<{ id: string; status: string; errorCode: string }>;
    expect(items).toEqual([
      expect.objectContaining({ id: dead.id, status: 'DEAD', errorCode: 'attempts_exhausted' }),
    ]);
  });
});
