import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { OutboxWorker } from '@common/outbox/outbox.worker';
import { SyncOutboxEntity } from '@common/outbox/infrastructure/persistence/sync-outbox.entity';
import { JiraCommentSyncService } from '@/modules/jira-sync/application/jira-comment-sync.service';
import { JiraConnectionEntity } from '@/modules/jira-sync/infrastructure/persistence/jira-connection.entity';
import {
  SyncLogEntity,
  SyncStatus,
} from '@/modules/jira-sync/infrastructure/persistence/sync-log.entity';
import { JiraStub } from './support/jira-stub';
import { ALL_STATUSES, DOING, makeTransition, TODO } from './support/fixtures';
import { SeedContext, seedBoard, seedCard, waitFor, waitForCall } from './support/seed';
import {
  bearer,
  BoardBody,
  createBoard,
  createCard,
  PREFIX,
  registerUser,
  TestUser,
} from '../../helpers';

const CLOUD_ID = 'cloud-component-test';

/**
 * One happy path per flow over the real HTTP gateway. The business rules behind each flow
 * (import mapping, duplicate/loop guards, notifications) are asserted in `test/jira-*.e2e-spec.ts`.
 */
describe('jira-sync pipeline (component, real gateway + stub)', () => {
  const stub = new JiraStub({ baseUrl: '', cloudId: CLOUD_ID });
  let app: INestApplication;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let dataSource: DataSource;
  let worker: OutboxWorker;
  let admin: TestUser;
  let issueCounter = 0;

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

  const linkedBoard = async (): Promise<BoardBody> => {
    const seeded = await seedBoard(ctx, 'Pipeline board', 'PIPE', ALL_STATUSES);
    return seeded.board;
  };

  const linkedCard = async (boardId: string, columnId: string) => {
    const issueKey = `PIPE-${++issueCounter}`;
    const seeded = await seedCard(
      ctx,
      { board: { id: boardId } as BoardBody, projectKey: 'PIPE', cloudId: CLOUD_ID },
      columnId,
      `Card ${issueCounter}`,
      issueKey,
      String(10000 + issueCounter),
      TODO,
      ALL_STATUSES.map(makeTransition),
    );
    return { card: seeded.card, issueKey: seeded.issueKey };
  };

  const moveCard = (user: TestUser, cardId: string, columnId: string) =>
    request(server)
      .patch(`${PREFIX}/cards/${cardId}/move`)
      .set(bearer(user))
      .send({ columnId, position: 0 })
      .expect(200);

  const addComment = (user: TestUser, cardId: string, text: string) =>
    request(server)
      .post(`${PREFIX}/cards/${cardId}/comments`)
      .set(bearer(user))
      .send({ text })
      .expect(201);

  const getOutboxRows = (boardId: string) =>
    dataSource
      .getRepository(SyncOutboxEntity)
      .find({ where: { boardId }, order: { sequence: 'ASC' } });

  const getSyncLogs = (cardId: string) =>
    dataSource.getRepository(SyncLogEntity).find({
      where: { mapping: { cardId } },
      order: { createdAt: 'ASC' },
    });

  beforeAll(async () => {
    await stub.start();
    process.env.JIRA_AUTH_BASE_URL = stub.url;
    process.env.JIRA_API_BASE_URL = stub.url;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();

    server = app.getHttpServer();
    dataSource = app.get(DataSource);
    worker = app.get(OutboxWorker);
    admin = await registerUser(app, 'pipeline-admin');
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
    stub.seedProject({
      id: '10000',
      key: 'PIPE',
      name: 'Pipeline Project',
      statuses: ALL_STATUSES,
    });
    issueCounter = 0;
  });

  it('expired access token triggers a refresh, then the call goes out with the new token', async () => {
    const b = await linkedBoard();
    const { card, issueKey } = await linkedCard(b.id, b.columns[0].id);

    const connections = dataSource.getRepository(JiraConnectionEntity);
    const conn = await connections.findOneOrFail({ where: { boardId: b.id } });
    conn.expiresAt = new Date(Date.now() - 1000);
    await connections.save(conn);

    await moveCard(admin, card.id, b.columns[1].id);
    await worker.drain();

    const rows = await getOutboxRows(b.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('SENT');

    const refreshCalls = stub.findCalls(
      (c) =>
        c.path === '/oauth/token' &&
        (c.body as Record<string, string>).grant_type === 'refresh_token',
    );
    expect(refreshCalls).toHaveLength(1);
    expect(refreshCalls[0].body).toHaveProperty('refresh_token', 'refresh-from-stub');

    const transitionCalls = stub.findCalls(
      (c) => c.path.includes('/transitions') && c.method === 'POST',
    );
    expect(transitionCalls).toHaveLength(1);
    expect(transitionCalls[0].headers.authorization).toBe('Bearer refreshed-access-token');
    expect(stub.issues.get(issueKey)?.status.id).toBe(DOING.id);
  });

  it('move -> outbox worker sends one transition and logs it', async () => {
    const b = await linkedBoard();
    const { card } = await linkedCard(b.id, b.columns[0].id);

    await moveCard(admin, card.id, b.columns[1].id);
    await worker.drain();

    const queued = await getOutboxRows(b.id);
    expect(queued).toHaveLength(1);
    expect(queued[0].status).toBe('SENT');

    const transitionCalls = stub.findCalls(
      (c) => c.path.includes('/transitions') && c.method === 'POST',
    );
    expect(transitionCalls).toHaveLength(1);
    expect(transitionCalls[0].body).toHaveProperty('transition.id', makeTransition(DOING).id);

    const sentLog = (await getSyncLogs(card.id)).find((l) => l.status === SyncStatus.SUCCESS);
    expect(sentLog?.payload).toHaveProperty('outcome', 'transitioned');
  });

  it('comment -> one comment POST on the stub, logged with the Jira comment id', async () => {
    const b = await linkedBoard();
    const { card } = await linkedCard(b.id, b.columns[0].id);

    await addComment(admin, card.id, 'Hello from BoardSync');
    await waitForCall(stub, (c) => c.path.includes('/comment') && c.method === 'POST', 5000);
    await waitFor(async () => {
      const logs = await getSyncLogs(card.id);
      return logs.some((l) => l.status === SyncStatus.SUCCESS);
    }, 5000);

    const commentCalls = stub.findCalls((c) => c.path.includes('/comment') && c.method === 'POST');
    expect(commentCalls).toHaveLength(1);
    expect(commentCalls[0].body).toHaveProperty('body');

    const successLog = (await getSyncLogs(card.id)).find((l) => l.status === SyncStatus.SUCCESS);
    expect(successLog?.payload).toHaveProperty('jiraCommentId');
  });

  it('comment on an unlinked card -> no stub call, checked after the deferred mirror finished', async () => {
    const b = await createBoard(app, admin, 'Unlinked board');
    const card = await createCard(app, admin, b.columns[0].id, 'Unlinked card');

    // The mirror runs detached from the request; await the very promise the listener started.
    const service = app.get(JiraCommentSyncService);
    const original = service.syncComment.bind(service);
    const started: Array<Promise<unknown>> = [];
    const spy = jest.spyOn(service, 'syncComment').mockImplementation((event) => {
      const run = original(event);
      started.push(run);
      return run;
    });
    try {
      await addComment(admin, card.id, 'No Jira link');
      await waitFor(() => started.length === 1, 2000);
      await Promise.all(started);
    } finally {
      spy.mockRestore();
    }

    expect(await getSyncLogs(card.id)).toHaveLength(0);
    expect(stub.findCalls()).toHaveLength(0);
  });
});
