import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { OUTBOX_CONFIG, OutboxConfig } from '@common/outbox/outbox.config';
import { OutboxWorker } from '@common/outbox/outbox.worker';
import { DataSource } from 'typeorm';
import { JiraStub } from '../component/jira-sync/support/jira-stub';
import {
  ALL_STATUSES,
  DOING,
  DONE,
  makeTransition,
  outboxRows,
  TODO,
} from '../component/jira-sync/support/fixtures';
import { SeedContext, seedBoard, waitFor, waitForCall } from '../component/jira-sync/support/seed';
import { bearer, BoardBody, createCard, PREFIX, registerUser, TestUser } from '../helpers';
import { assertWithinBudget, record } from './support/latency';

const CLOUD_ID = 'cloud-outbound-test';
const BUDGET_MS = 5000;
/** Above the budget: only the immediate wake-up after a move can deliver within it. */
const POLL_INTERVAL_SECONDS = 30;
const SAMPLES = 5;

interface BoardCard {
  id: string;
  jiraIssueKey: string | null;
}

interface BoardColumn {
  id: string;
  type: string;
  cards: BoardCard[];
}

interface BoardView {
  columns: BoardColumn[];
}

interface SyncLogPage {
  items: Array<{ direction: string; status: string; payload: Record<string, unknown> }>;
}

describe('jira-outbound (system, real gateway + stub, real outbox worker)', () => {
  const stub = new JiraStub({ baseUrl: '', cloudId: CLOUD_ID });

  let app: INestApplication;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let dataSource: DataSource;
  let worker: OutboxWorker;
  let admin: TestUser;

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

  const seedIssues = (count: number): void => {
    for (let i = 1; i <= count; i++) {
      const key = `OUT-${i}`;
      stub.seedIssue({
        id: String(70000 + i),
        key,
        summary: `Outbound issue ${i}`,
        status: i % 3 === 0 ? DONE : i % 3 === 1 ? TODO : DOING,
        assignee: null,
        reporter: { accountId: 'stub-user', displayName: 'Stub User', active: true },
        created: new Date().toISOString(),
        updated: new Date().toISOString(),
      });
      stub.seedTransitions(key, ALL_STATUSES.map(makeTransition));
    }
  };

  const linkedBoard = async (): Promise<BoardBody> => {
    const seeded = await seedBoard(ctx, 'Outbound board', 'OUT', ALL_STATUSES);
    return seeded.board;
  };

  const importBoard = async (boardId: string): Promise<void> => {
    await request(server)
      .post(`${PREFIX}/jira/import`)
      .set(bearer(admin))
      .send({ boardId, projectKey: 'OUT' })
      .expect(200);
  };

  const getBoardView = async (boardId: string): Promise<BoardView> => {
    const resp = await request(server)
      .get(`${PREFIX}/boards/${boardId}`)
      .set(bearer(admin))
      .expect(200);
    return resp.body as BoardView;
  };

  const column = (view: BoardView, type: string): BoardColumn => {
    const found = view.columns.find((c) => c.type === type);
    if (!found) {
      throw new Error(`Column of type ${type} not found`);
    }
    return found;
  };

  const moveCard = (cardId: string, columnId: string) =>
    request(server)
      .patch(`${PREFIX}/cards/${cardId}/move`)
      .set(bearer(admin))
      .send({ columnId, position: 0 })
      .expect(200);

  const transitionCalls = () =>
    stub.findCalls((c) => c.method === 'POST' && c.path.includes('/transitions'));

  const syncLogs = async (boardId: string): Promise<SyncLogPage['items']> => {
    const resp = await request(server)
      .get(`${PREFIX}/jira/sync-logs`)
      .query({ boardId })
      .set(bearer(admin))
      .expect(200);
    return (resp.body as SyncLogPage).items;
  };

  beforeAll(async () => {
    process.env.OUTBOX_POLL_INTERVAL_SECONDS = String(POLL_INTERVAL_SECONDS);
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

    // The worker's own poller is running (started at bootstrap) but will not fire again within
    // the budget, so a delivery below 5 s can only come from JiraStatusSyncListener -> kick().
    expect(app.get<OutboxConfig>(OUTBOX_CONFIG).pollIntervalSeconds * 1000).toBeGreaterThan(
      BUDGET_MS,
    );

    admin = await registerUser(app, 'outbound-admin');
  });

  afterAll(async () => {
    await worker.stop();
    await app.close();
    await stub.stop();
    delete process.env.JIRA_AUTH_BASE_URL;
    delete process.env.JIRA_API_BASE_URL;
    delete process.env.OUTBOX_POLL_INTERVAL_SECONDS;
  });

  beforeEach(() => {
    stub.reset();
    stub.seedProject({ id: '40000', key: 'OUT', name: 'Outbound Project', statuses: ALL_STATUSES });
  });

  it('move linked card -> the running worker is kicked and the stub receives the transition within the budget (FR-06)', async () => {
    seedIssues(3 * SAMPLES);
    const board = await linkedBoard();
    await importBoard(board.id);

    const view = await getBoardView(board.id);
    const todoCards = column(view, 'TODO').cards;
    const target = column(view, 'IN_PROGRESS');
    expect(todoCards.length).toBeGreaterThanOrEqual(SAMPLES);

    const moved: string[] = [];
    for (const card of todoCards.slice(0, SAMPLES)) {
      const issueKey = card.jiraIssueKey;
      if (!issueKey) {
        throw new Error('Imported card has no jiraIssueKey');
      }

      const tStart = Date.now();
      await moveCard(card.id, target.id);
      // No drain(): the transition goes out through the worker the listener wakes.
      const call = await waitForCall(
        stub,
        (c) => c.method === 'POST' && c.path.endsWith(`/issue/${issueKey}/transitions`),
        BUDGET_MS,
      );
      expect(call.body).toHaveProperty('transition.id', makeTransition(DOING).id);
      record('move->stub', call.receivedAt - tStart);
      moved.push(issueKey);
    }
    assertWithinBudget('move->stub', BUDGET_MS);
    expect(transitionCalls()).toHaveLength(SAMPLES);

    // The sync log (checklist step 4) shows one `transitioned` entry per moved issue.
    await waitFor(async () => {
      const done = (await syncLogs(board.id)).filter((l) => l.payload.outcome === 'transitioned');
      return done.length >= SAMPLES;
    }, BUDGET_MS);
    const entries = (await syncLogs(board.id)).filter((l) => l.payload.outcome === 'transitioned');
    expect(entries.map((l) => l.payload.issueKey).sort()).toEqual([...moved].sort());
    expect(entries.every((l) => l.direction === 'TO_JIRA' && l.status === 'SUCCESS')).toBe(true);
  });

  it('same-column move does NOT call Jira', async () => {
    seedIssues(1);
    const board = await linkedBoard();
    await importBoard(board.id);

    const view = await getBoardView(board.id);
    const todo = column(view, 'TODO');
    await moveCard(todo.cards[0].id, todo.id);

    expect(await outboxRows(dataSource, board.id)).toHaveLength(0);
    expect(transitionCalls()).toHaveLength(0);
  });

  it('manually created card on a linked board does NOT call Jira', async () => {
    const board = await linkedBoard();
    const view = await getBoardView(board.id);
    const todo = column(view, 'TODO');
    const inProgress = column(view, 'IN_PROGRESS');

    const card = await createCard(app, admin, todo.id, 'Manual card');
    await moveCard(card.id, inProgress.id);

    expect(await outboxRows(dataSource, board.id)).toHaveLength(0);
    expect(transitionCalls()).toHaveLength(0);
  });
});
