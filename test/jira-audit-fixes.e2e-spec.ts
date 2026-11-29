import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { OutboxWorker } from '../src/common/outbox/outbox.worker';
import {
  DoTransitionInput,
  GetIssueInput,
  JIRA_GATEWAY,
  JiraStatus,
} from '../src/modules/jira-sync/application/jira-gateway.port';
import { JiraSyncConflictDetector } from '../src/modules/jira-sync/application/jira-sync-conflict.detector';
import { JiraWebhookLifecycleService } from '../src/modules/jira-sync/application/jira-webhook-lifecycle.service';
import { bearer, CardBody, PREFIX, registerUser, sleep, TestUser } from './helpers';
import { jiraStatus, JiraHarness, LinkedCard } from './jira-harness';

const TODO = jiraStatus('1', 'To Do', 'new');
const DOING = jiraStatus('3', 'In Progress', 'indeterminate');
const DONE = jiraStatus('9', 'Done', 'done');
const ALL = [TODO, DOING, DONE];
const DAY_MS = 86_400_000;

/** Jira stand-in: one status per issue, every status reachable, webhook calls recorded. */
class FakeJira {
  readonly statuses = new Map<string, JiraStatus>();
  readonly doTransitionCalls: DoTransitionInput[] = [];
  readonly refreshedBoards: string[] = [];
  readonly deletedWebhooks: Array<{ boardId: string; webhookIds: readonly number[] }> = [];

  getIssue(input: GetIssueInput) {
    const current = this.statuses.get(input.issueIdOrKey) ?? TODO;
    return Promise.resolve({ id: '1', key: input.issueIdOrKey, status: current });
  }

  listTransitions() {
    return Promise.resolve({
      transitions: ALL.map((to) => ({
        id: `${to.id}1`,
        name: `To ${to.name}`,
        to,
        hasScreen: false,
        isGlobal: true,
        isInitial: false,
        isConditional: false,
        isAvailable: true,
      })),
    });
  }

  doTransition(input: DoTransitionInput) {
    this.doTransitionCalls.push(input);
    const target = ALL.find((s) => `${s.id}1` === input.transitionId);
    if (target) this.statuses.set(input.issueIdOrKey, target);
    return Promise.resolve();
  }

  registerWebhook() {
    return Promise.resolve({ webhookRegistrationResult: [{ createdWebhookId: 900 }] });
  }

  listWebhooks() {
    return Promise.resolve({ values: [], startAt: 0, maxResults: 100, total: 0, isLast: true });
  }

  refreshWebhooks(input: { boardId: string }) {
    this.refreshedBoards.push(input.boardId);
    return Promise.resolve({ expirationDate: new Date(Date.now() + 30 * DAY_MS).toISOString() });
  }

  deleteWebhooks(input: { boardId: string; webhookIds: readonly number[] }) {
    this.deletedWebhooks.push(input);
    return Promise.resolve();
  }
}

describe('Jira release-audit fixes (e2e)', () => {
  const jira = new FakeJira();
  let app: INestApplication;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let dataSource: DataSource;
  let harness: JiraHarness;
  let admin: TestUser;

  const count = async (table: string, column: string, id: string): Promise<number> => {
    const [row] = await dataSource.query<Array<{ n: string }>>(
      `SELECT count(*) AS n FROM ${table} WHERE ${column} = $1`,
      [id],
    );
    return Number(row.n);
  };

  const columnOf = async (cardId: string): Promise<string> =>
    (
      (await request(server).get(`${PREFIX}/cards/${cardId}`).set(bearer(admin)).expect(200))
        .body as CardBody
    ).columnId;

  const insertOutboxRow = (linked: LinkedCard) =>
    dataSource.query(
      `INSERT INTO sync_outbox (operation, board_id, card_id, payload, status, available_at)
       VALUES ('TRANSITION_ISSUE', $1, $2, $3, 'PENDING', now() + interval '1 hour')`,
      [
        linked.board.id,
        linked.card.id,
        JSON.stringify({
          cardId: linked.card.id,
          boardId: linked.board.id,
          jiraIssueKey: linked.issueKey,
          fromColumnId: linked.columns[0],
          targetColumnId: linked.columns[2],
        }),
      ],
    );

  const insertConflict = (linked: LinkedCard, boardColumn: string, jiraColumn: string) =>
    dataSource.query<Array<{ id: string }>>(
      `INSERT INTO sync_conflict_log (board_id, card_id, mapping_id, jira_issue_key,
         board_column_id, board_status, board_changed_at, jira_column_id, jira_status,
         jira_changed_at)
       VALUES ($1, $2, $3, $4, $5, 'Done', now() - interval '1 second', $6, 'In Progress', now())
       RETURNING id`,
      [linked.board.id, linked.card.id, linked.mappingId, linked.issueKey, boardColumn, jiraColumn],
    );

  const insertSyncLog = (mappingId: string, ageDays: number) =>
    dataSource.query<Array<{ id: string }>>(
      `INSERT INTO sync_logs (direction, status, payload, mapping_id, "createdAt")
       VALUES ('TO_JIRA', 'SUCCESS', '{}', $1, now() - make_interval(days => $2)) RETURNING id`,
      [mappingId, ageDays],
    );

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(JIRA_GATEWAY)
      .useValue(jira)
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.init();
    server = app.getHttpServer();
    dataSource = app.get(DataSource);
    harness = new JiraHarness(app, 'https://audit-fixes.atlassian.net', 'AUD');
    admin = await registerUser(app, 'audit-fixes-admin');
  });

  afterAll(() => app.close());

  describe('C-5 / SEC-1: deleting a board or a card removes its Jira data', () => {
    it('deletes every Jira row of a deleted board and deregisters its webhook', async () => {
      const board = await harness.linkedBoard(admin, 'Board to delete');
      const linked = await harness.linkedCard(admin, board);
      await dataSource.query(
        `INSERT INTO jira_webhooks (board_id, project_key, webhook_id, url, events, jql_filter,
           expires_at)
         VALUES ($1, 'AUD', 777, 'https://app.test/hook', '{jira:issue_updated}',
           'project = "AUD"', now() + interval '20 days')`,
        [board.id],
      );
      await dataSource.query(
        `INSERT INTO jira_status_mappings (board_id, jira_status_id, jira_status_name, column_id)
         VALUES ($1, '3', 'In Progress', $2)`,
        [board.id, linked.columns[1]],
      );
      await dataSource.query(
        `INSERT INTO jira_oauth_states (state, "codeVerifierEnc", user_id, board_id, "expiresAt")
         VALUES ($1, 'enc', $2, $3, now() + interval '10 minutes')`,
        [randomUUID(), admin.id, board.id],
      );
      await dataSource.query(
        `INSERT INTO notifications (recipient_id, board_id, type, payload)
         VALUES ($1, $2, 'jira.conflict', '{}')`,
        [admin.id, board.id],
      );
      await insertConflict(linked, linked.columns[2], linked.columns[1]);
      await insertOutboxRow(linked);

      await request(server).delete(`${PREFIX}/boards/${board.id}`).set(bearer(admin)).expect(204);
      // The Jira cleanup runs after the response, so the delete never waits for Atlassian.
      const deadline = Date.now() + 5_000;
      while ((await count('jira_connections', 'board_id', board.id)) > 0) {
        if (Date.now() > deadline) throw new Error('board Jira data was not deleted');
        await sleep(25);
      }

      for (const table of [
        'jira_connections',
        'jira_webhooks',
        'jira_status_mappings',
        'jira_issue_mappings',
        'sync_conflict_log',
        'jira_oauth_states',
        'sync_outbox',
        'notifications',
      ]) {
        await expect(count(table, 'board_id', board.id)).resolves.toBe(0);
      }
      expect(jira.deletedWebhooks).toContainEqual(
        expect.objectContaining({ boardId: board.id, webhookIds: [777] }),
      );
    });

    it('lets the webhook sweep drop, not refresh, the webhook of a board that no longer exists', async () => {
      const orphan = randomUUID();
      await dataSource.query(
        `INSERT INTO jira_connections (board_id, connected_by_id, "cloudId", "siteUrl",
           "accessTokenEnc", "refreshTokenEnc", "expiresAt", scopes, "connectedAt")
         VALUES ($1, $2, 'cloud-orphan', 'https://orphan.atlassian.net', 'enc', 'enc',
           now() + interval '1 hour', '{manage:jira-webhook}', now())`,
        [orphan, admin.id],
      );
      await dataSource.query(
        `INSERT INTO jira_webhooks (board_id, project_key, webhook_id, url, events, jql_filter,
           expires_at)
         VALUES ($1, 'AUD', 778, 'https://app.test/hook', '{jira:issue_updated}',
           'project = "AUD"', now() + interval '1 day')`,
        [orphan],
      );

      await app.get(JiraWebhookLifecycleService).sweep();

      expect(jira.refreshedBoards).not.toContain(orphan);
      await expect(count('jira_webhooks', 'board_id', orphan)).resolves.toBe(0);
      await expect(count('jira_connections', 'board_id', orphan)).resolves.toBe(0);
    });

    it('deletes the issue link, conflicts and queued Jira work of a deleted card', async () => {
      const board = await harness.linkedBoard(admin, 'Card delete board');
      const linked = await harness.linkedCard(admin, board);
      await insertConflict(linked, linked.columns[2], linked.columns[1]);
      await insertOutboxRow(linked);

      await request(server)
        .delete(`${PREFIX}/cards/${linked.card.id}`)
        .set(bearer(admin))
        .expect(204);

      await expect(count('jira_issue_mappings', 'card_id', linked.card.id)).resolves.toBe(0);
      await expect(count('sync_conflict_log', 'card_id', linked.card.id)).resolves.toBe(0);
      await expect(count('sync_outbox', 'card_id', linked.card.id)).resolves.toBe(0);
      await expect(count('jira_connections', 'board_id', board.id)).resolves.toBe(1);
    });
  });

  describe('C-6: the watermark check and the card move are one step', () => {
    it('leaves the card in the newer status when an older delivery is still in flight', async () => {
      const board = await harness.linkedBoard(admin, 'Watermark board');
      const linked = await harness.linkedCard(admin, board);
      const [, doing, done] = linked.columns;
      const detector = app.get(JiraSyncConflictDetector);
      const original = detector.noteJiraChange.bind(detector);
      let entered!: () => void;
      const inGate = new Promise<void>((resolve) => (entered = resolve));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const spy = jest
        .spyOn(detector, 'noteJiraChange')
        .mockImplementation(async (...args: Parameters<typeof detector.noteJiraChange>) => {
          if (args[1].statusId === DOING.id) {
            entered();
            await gate;
          }
          return original(...args);
        });

      try {
        const now = Date.now();
        const older = harness.deliver(harness.statusChange(linked.issueKey, DOING, now)).then();
        await inGate;
        const newer = harness
          .deliver(harness.statusChange(linked.issueKey, DONE, now + 1_000))
          .then();
        await sleep(300);
        release();
        await Promise.all([older, newer]);
      } finally {
        spy.mockRestore();
      }

      await expect(columnOf(linked.card.id)).resolves.toBe(done);
      expect(doing).not.toBe(done);
    });
  });

  describe("C-7: resolving a conflict in BoardSync's favour goes through the outbox", () => {
    it('queues a TRANSITION_ISSUE row instead of calling Jira, and the worker sends it', async () => {
      const board = await harness.linkedBoard(admin, 'Resolve board');
      const linked = await harness.linkedCard(admin, board);
      const [, doing, done] = linked.columns;
      // Jira won the conflict 1 s ago: the card sits in Jira's column (In Progress).
      await request(server)
        .patch(`${PREFIX}/cards/${linked.card.id}/move`)
        .set(bearer(admin))
        .send({ columnId: doing, position: 0 })
        .expect(200);
      await dataSource.query(`DELETE FROM sync_outbox WHERE card_id = $1`, [linked.card.id]);
      await dataSource.query(
        `UPDATE jira_issue_mappings SET last_jira_change_at = now(), last_jira_column_id = $2,
           last_jira_status_name = 'In Progress' WHERE id = $1`,
        [linked.mappingId, doing],
      );
      jira.statuses.set(linked.issueKey, DOING);
      const [conflict] = await insertConflict(linked, done, doing);
      jira.doTransitionCalls.length = 0;

      await request(server)
        .post(`${PREFIX}/jira/conflicts/${conflict.id}/resolve`)
        .set(bearer(admin))
        .send({ resolution: 'boardsync' })
        .expect(200);

      expect(jira.doTransitionCalls).toHaveLength(0);
      const rows = await dataSource.query<Array<{ payload: { targetColumnId: string } }>>(
        `SELECT payload FROM sync_outbox
          WHERE card_id = $1 AND operation = 'TRANSITION_ISSUE' AND status = 'PENDING'`,
        [linked.card.id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].payload.targetColumnId).toBe(done);
      await expect(columnOf(linked.card.id)).resolves.toBe(done);

      await app.get(OutboxWorker).drain();

      // drain() also runs rows other spec files left in the shared database.
      expect(jira.doTransitionCalls.filter((call) => call.boardId === board.id)).toEqual([
        expect.objectContaining({ issueIdOrKey: linked.issueKey, transitionId: `${DONE.id}1` }),
      ]);
      await expect(columnOf(linked.card.id)).resolves.toBe(done);
    });
  });

  describe('P-2: sync_logs index and retention', () => {
    it('indexes sync_logs by mapping and newest first', async () => {
      const rows = await dataSource.query<Array<{ indexdef: string }>>(
        `SELECT indexdef FROM pg_indexes WHERE tablename = 'sync_logs'`,
      );
      expect(rows.map((row) => row.indexdef)).toContainEqual(
        expect.stringMatching(/\(mapping_id, "createdAt" DESC, id DESC\)/),
      );
    });

    it('purges sync logs older than the retention period on the maintenance sweep', async () => {
      const board = await harness.linkedBoard(admin, 'Retention board');
      const linked = await harness.linkedCard(admin, board);
      const [old] = await insertSyncLog(linked.mappingId, 31);
      const [recent] = await insertSyncLog(linked.mappingId, 29);

      await app.get(JiraWebhookLifecycleService).sweep();

      await expect(count('sync_logs', 'id', old.id)).resolves.toBe(0);
      await expect(count('sync_logs', 'id', recent.id)).resolves.toBe(1);
    });

    it('answers 400 for a sync-log cursor that is not on the board (JS-5)', async () => {
      const board = await harness.linkedBoard(admin, 'Cursor board');
      await request(server)
        .get(`${PREFIX}/jira/sync-logs`)
        .query({ boardId: board.id, cursor: randomUUID() })
        .set(bearer(admin))
        .expect(400);
    });
  });
});
