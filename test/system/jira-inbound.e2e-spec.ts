import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { OUTBOX_CONFIG, OutboxConfig } from '@common/outbox/outbox.config';
import { OutboxWorker } from '@common/outbox/outbox.worker';
import { JiraStatus, JiraStub } from '../component/jira-sync/support/jira-stub';
import {
  ALL_STATUSES,
  buildStatusPayload,
  deliverWebhook,
  DOING,
  DONE,
  makeTransition,
  STUB_SITE,
  TODO,
} from '../component/jira-sync/support/fixtures';
import { SeedContext, seedBoard } from '../component/jira-sync/support/seed';
import { bearer, BoardBody, PREFIX, registerUser, TestUser } from '../helpers';
import { assertWithinBudget, record } from './support/latency';

const CLOUD_ID = 'cloud-inbound-test';
const BUDGET_MS = 5000;
const SAMPLES = 5;
const MOVE_EVENT = 'card.moved';
const JOIN_EVENT = 'board:join';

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

describe('jira-inbound (system, real gateway + stub)', () => {
  const stub = new JiraStub({ baseUrl: '', cloudId: CLOUD_ID });
  const issueIds = new Map<string, string>();

  let app: INestApplication;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let dataSource: DataSource;
  let worker: OutboxWorker;
  let admin: TestUser;
  let baseUrl: string;
  let changelogCounter = 0;
  const sockets: Socket[] = [];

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
    issueIds.clear();
    for (let i = 1; i <= count; i++) {
      const key = `INB-${i}`;
      const id = String(80000 + i);
      issueIds.set(key, id);
      stub.seedIssue({
        id,
        key,
        summary: `Inbound issue ${i}`,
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
    const seeded = await seedBoard(ctx, 'Inbound board', 'INB', ALL_STATUSES);
    return seeded.board;
  };

  const importBoard = async (boardId: string): Promise<void> => {
    await request(server)
      .post(`${PREFIX}/jira/import`)
      .set(bearer(admin))
      .send({ boardId, projectKey: 'INB' })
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

  const statusWebhook = (issueKey: string, to: JiraStatus, signature?: string) => {
    const issueId = issueIds.get(issueKey);
    if (!issueId) {
      throw new Error(`Unknown issue ${issueKey}`);
    }
    return deliverWebhook(
      server,
      buildStatusPayload({
        site: STUB_SITE,
        issueKey,
        issueId,
        status: to,
        timestamp: Date.now(),
        changelogId: `chg-${++changelogCounter}`,
      }),
      signature,
    );
  };

  const connectSocket = (token: string): Promise<Socket> =>
    new Promise((resolve, reject) => {
      const s = io(`${baseUrl}/realtime`, {
        auth: { token },
        transports: ['websocket'],
        reconnection: false,
      });
      sockets.push(s);
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });

  const joinBoard = async (s: Socket, boardId: string): Promise<void> => {
    await s.emitWithAck(JOIN_EVENT, { boardId });
  };

  // Registered BEFORE the webhook is sent; resolves with the arrival time. The no-op catch keeps
  // a timeout from becoming an unhandled rejection when the test fails earlier; whoever awaits
  // the promise still sees the rejection.
  const waitForMove = (s: Socket, timeoutMs = BUDGET_MS): Promise<number> => {
    const arrived = new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${MOVE_EVENT} not received`)), timeoutMs);
      s.once(MOVE_EVENT, () => {
        clearTimeout(timer);
        resolve(Date.now());
      });
    });
    arrived.catch(() => undefined);
    return arrived;
  };

  const transitionCalls = () =>
    stub.findCalls((c) => c.method === 'POST' && c.path.includes('/transitions'));

  beforeAll(async () => {
    process.env.OUTBOX_POLL_INTERVAL_SECONDS = '0';
    await stub.start();
    process.env.JIRA_AUTH_BASE_URL = stub.url;
    process.env.JIRA_API_BASE_URL = stub.url;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    // rawBody: the webhook signature covers the exact bytes Jira sent.
    app = moduleRef.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.init();
    // A real listening socket: the realtime gateway is reached with a socket.io client.
    await app.listen(0);
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

    server = app.getHttpServer();
    dataSource = app.get(DataSource);
    worker = app.get(OutboxWorker);
    expect(app.get<OutboxConfig>(OUTBOX_CONFIG).pollIntervalSeconds).toBe(0);

    admin = await registerUser(app, 'inbound-admin');
  });

  afterAll(async () => {
    sockets.forEach((s) => s.close());
    await worker.stop();
    await app.close();
    await stub.stop();
    delete process.env.JIRA_AUTH_BASE_URL;
    delete process.env.JIRA_API_BASE_URL;
    delete process.env.OUTBOX_POLL_INTERVAL_SECONDS;
  });

  beforeEach(() => {
    stub.reset();
    stub.seedProject({ id: '50000', key: 'INB', name: 'Inbound Project', statuses: ALL_STATUSES });
  });

  it('webhook status change -> card moves and socket event arrives (FR-07)', async () => {
    seedIssues(3 * SAMPLES);
    const board = await linkedBoard();
    await importBoard(board.id);

    const view = await getBoardView(board.id);
    const todoCards = column(view, 'TODO').cards;
    const target = column(view, 'IN_PROGRESS');
    expect(todoCards.length).toBeGreaterThanOrEqual(SAMPLES);

    const socket = await connectSocket(admin.token);
    await joinBoard(socket, board.id);

    for (const card of todoCards.slice(0, SAMPLES)) {
      const issueKey = card.jiraIssueKey;
      if (!issueKey) {
        throw new Error('Imported card has no jiraIssueKey');
      }
      const moved = waitForMove(socket);

      const tStart = Date.now();
      await statusWebhook(issueKey, DOING).expect(200);
      const dbMs = Date.now() - tStart;

      const after = await getBoardView(board.id);
      expect(column(after, 'IN_PROGRESS').cards.map((c) => c.id)).toContain(card.id);
      expect(column(after, 'TODO').cards.map((c) => c.id)).not.toContain(card.id);
      expect(target.id).toBe(column(after, 'IN_PROGRESS').id);

      record('webhook->db', dbMs);
      record('webhook->socket', (await moved) - tStart);
    }
    assertWithinBudget('webhook->db', BUDGET_MS);
    assertWithinBudget('webhook->socket', BUDGET_MS);

    // Loop guard: an inbound (origin jira) move must not produce an outbound transition.
    await worker.drain();
    expect(transitionCalls()).toHaveLength(0);
  });

  it('invalid signature -> 401 and card unchanged', async () => {
    seedIssues(1);
    const board = await linkedBoard();
    await importBoard(board.id);

    const view = await getBoardView(board.id);
    const card = column(view, 'TODO').cards[0];
    const issueKey = card.jiraIssueKey;
    if (!issueKey) {
      throw new Error('Imported card has no jiraIssueKey');
    }

    await statusWebhook(issueKey, DOING, `sha256=${'0'.repeat(64)}`).expect(401);

    const after = await getBoardView(board.id);
    expect(column(after, 'TODO').cards.map((c) => c.id)).toContain(card.id);
  });
});
