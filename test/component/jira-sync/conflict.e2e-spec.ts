import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import {
  loadOutboxConfig,
  OUTBOX_CLOCK,
  OUTBOX_CONFIG,
  OutboxConfig,
} from '@common/outbox/outbox.config';
import { SyncOutboxEntity } from '@common/outbox/infrastructure/persistence/sync-outbox.entity';
import { OutboxWorker } from '@common/outbox/outbox.worker';
import { JiraStatus, JiraStub } from './support/jira-stub';
import {
  ALL_STATUSES,
  buildStatusPayload,
  deliverWebhook,
  DONE,
  makeTransition,
  MutableClock,
  STUB_SITE,
  TODO,
} from './support/fixtures';
import { SeededBoard, SeedContext, seedBoard, seedCard } from './support/seed';
import { bearer, CardBody, PREFIX, registerUser, TestUser } from '../../helpers';

const CLOUD_ID = 'cloud-conflict-test';
const PROJECT_KEY = 'CNF';

interface ConflictPageBody {
  items: Array<{
    id: string;
    resolution: string;
    boardStatus: string;
    jiraStatus: string;
    jiraIssueKey: string;
  }>;
}

interface NotificationPageBody {
  items: Array<{ id: string; type: string; payload: Record<string, unknown> }>;
}

describe('jira-sync conflict resolution (component, real gateway + stub)', () => {
  const stub = new JiraStub({ baseUrl: '', cloudId: CLOUD_ID });
  const clock = new MutableClock();
  let app: INestApplication;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let dataSource: DataSource;
  let worker: OutboxWorker;
  let admin: TestUser;
  let issueCounter = 0;
  let boardCounter = 0;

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

  const linkedBoard = (): Promise<SeededBoard> =>
    seedBoard(ctx, `Conflict board ${++boardCounter}`, PROJECT_KEY, ALL_STATUSES);

  const linkedCard = async (
    seeded: SeededBoard,
    columnId: string,
  ): Promise<{ card: CardBody; issueKey: string; issueId: string }> => {
    const issueKey = `${PROJECT_KEY}-${++issueCounter}`;
    const issueId = String(30000 + issueCounter);
    const result = await seedCard(
      ctx,
      seeded,
      columnId,
      `Conflict card ${issueCounter}`,
      issueKey,
      issueId,
      TODO,
      ALL_STATUSES.map(makeTransition),
    );
    return { card: result.card, issueKey, issueId };
  };

  const deliver = (issueKey: string, issueId: string, status: JiraStatus, at: number, id: string) =>
    deliverWebhook(
      server,
      buildStatusPayload({
        site: STUB_SITE,
        issueKey,
        issueId,
        status,
        timestamp: at,
        changelogId: id,
      }),
    );

  const moveCard = (cardId: string, columnId: string) =>
    request(server)
      .patch(`${PREFIX}/cards/${cardId}/move`)
      .set(bearer(admin))
      .send({ columnId, position: 0 })
      .expect(200);

  const getCard = async (cardId: string): Promise<CardBody> => {
    const response = await request(server)
      .get(`${PREFIX}/cards/${cardId}`)
      .set(bearer(admin))
      .expect(200);
    return response.body as CardBody;
  };

  const outboxRows = (boardId: string) =>
    dataSource
      .getRepository(SyncOutboxEntity)
      .find({ where: { boardId }, order: { sequence: 'ASC' } });

  const transitionPosts = () =>
    stub.findCalls((c) => c.method === 'POST' && c.path.endsWith('/transitions'));

  beforeAll(async () => {
    await stub.start();
    process.env.JIRA_AUTH_BASE_URL = stub.url;
    process.env.JIRA_API_BASE_URL = stub.url;

    const config: OutboxConfig = { ...loadOutboxConfig(), pollIntervalSeconds: 0 };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OUTBOX_CONFIG)
      .useValue(config)
      .overrideProvider(OUTBOX_CLOCK)
      .useValue(clock)
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.init();

    server = app.getHttpServer();
    dataSource = app.get(DataSource);
    worker = app.get(OutboxWorker);
    admin = await registerUser(app, 'conflict-admin');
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
  });

  it('local move then Jira webhook within 5 s -> Jira wins without a transition', async () => {
    const seeded = await linkedBoard();
    const b = seeded.board;
    const { card, issueKey, issueId } = await linkedCard(seeded, b.columns[0].id);
    const warn = jest.spyOn(Logger.prototype, 'warn');

    try {
      // Spec order: the user moves first...
      await moveCard(card.id, b.columns[1].id);

      const queued = await outboxRows(b.id);
      expect(queued).toHaveLength(1);
      expect(queued[0].status).toBe('PENDING');
      const moveAt = new Date(String(queued[0].payload['occurredAt'])).getTime();

      // ...and Jira reports the issue in another status 2 s later (same clock the detector reads).
      const issue = stub.issues.get(issueKey);
      expect(issue).toBeTruthy();
      stub.seedIssue({ ...issue, status: DONE });
      await deliver(issueKey, issueId, DONE, moveAt + 2_000, 'chg-local-first').expect(200);

      // The inbound sync moves the card to Done; the pending outbound move must not be sent.
      expect((await getCard(card.id)).columnId).toBe(b.columns[2].id);

      await worker.drain();

      expect((await getCard(card.id)).columnId).toBe(b.columns[2].id);
      expect(transitionPosts()).toHaveLength(0);
      expect(stub.issues.get(issueKey)?.status.id).toBe(DONE.id);

      const sent = await outboxRows(b.id);
      expect(sent).toHaveLength(1);
      expect(sent[0].status).toBe('SENT');

      const conflicts = await request(server)
        .get(`${PREFIX}/jira/conflicts`)
        .query({ boardId: b.id })
        .set(bearer(admin))
        .expect(200);
      const conflictItems = (conflicts.body as ConflictPageBody).items;
      expect(conflictItems).toHaveLength(1);
      expect(conflictItems[0].resolution).toBe('jira');
      expect(conflictItems[0].boardStatus).toBe(b.columns[1].title);
      expect(conflictItems[0].jiraStatus).toBe(DONE.name);
      expect(conflictItems[0].jiraIssueKey).toBe(issueKey);

      const notifications = await request(server)
        .get(`${PREFIX}/notifications`)
        .set(bearer(admin))
        .expect(200);
      const conflictNotification = (notifications.body as NotificationPageBody).items.find(
        (item) => item.type === 'jira.conflict',
      );
      expect(conflictNotification).toBeTruthy();
      expect(conflictNotification.payload['conflictId']).toBe(conflictItems[0].id);

      const logged = warn.mock.calls.map((call) => String(call[0]));
      expect(logged.some((line) => /Sync conflict .* Jira wins/.test(line))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('Jira webhook first, local move within 5 s -> Jira wins without a transition', async () => {
    const seeded = await linkedBoard();
    const b = seeded.board;
    const { card, issueKey, issueId } = await linkedCard(seeded, b.columns[0].id);

    const jiraAt = Date.now();
    const issue = stub.issues.get(issueKey);
    expect(issue).toBeTruthy();
    stub.seedIssue({ ...issue, status: DONE });
    await deliver(issueKey, issueId, DONE, jiraAt, 'chg-jira-first').expect(200);
    expect((await getCard(card.id)).columnId).toBe(b.columns[2].id);

    await moveCard(card.id, b.columns[1].id);

    const queued = await outboxRows(b.id);
    expect(queued).toHaveLength(1);
    const moveAt = new Date(String(queued[0].payload['occurredAt'])).getTime();
    expect(Math.abs(moveAt - jiraAt)).toBeLessThanOrEqual(5_000);

    await worker.drain();

    expect((await getCard(card.id)).columnId).toBe(b.columns[2].id);
    expect(transitionPosts()).toHaveLength(0);
    expect(stub.issues.get(issueKey)?.status.id).toBe(DONE.id);

    const sent = await outboxRows(b.id);
    expect(sent).toHaveLength(1);
    expect(sent[0].status).toBe('SENT');

    const conflicts = await request(server)
      .get(`${PREFIX}/jira/conflicts`)
      .query({ boardId: b.id })
      .set(bearer(admin))
      .expect(200);
    const conflictItems = (conflicts.body as ConflictPageBody).items;
    expect(conflictItems).toHaveLength(1);
    expect(conflictItems[0].resolution).toBe('jira');
    expect(conflictItems[0].boardStatus).toBe(b.columns[1].title);
    expect(conflictItems[0].jiraStatus).toBe(DONE.name);
    expect(conflictItems[0].jiraIssueKey).toBe(issueKey);
  });
});
