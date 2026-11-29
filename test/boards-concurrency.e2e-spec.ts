import { INestApplication } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import { BoardAccessService } from '../src/modules/boards/application/board-access.service';
import { DeadlineRemindersService } from '../src/modules/boards/application/deadline-reminders.service';
import { BoardEntity } from '../src/modules/boards/infrastructure/persistence/board.entity';
import { BoardMembershipEntity } from '../src/modules/boards/infrastructure/persistence/board-membership.entity';
import { bearer, createBoard, createCard, createTestApp, PREFIX, registerUser } from './helpers';

/**
 * Release-audit regressions (C-1..C-4, SEC-3, SEC-4, SEC-10, FE-5, P-1). The races are made
 * deterministic by holding one request at a gate (after its access check, or before its
 * transaction) while a second request commits.
 */
describe('Boards concurrency and audit regressions (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let server: ReturnType<INestApplication['getHttpServer']>;

  /** Holds the next call of `target[method]` after it resolved, until `release()`. */
  function gateNext(target: object, method: string) {
    const host = target as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const original = host[method];
    let release!: () => void;
    const opened = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const hit = new Promise<void>((r) => (reached = r));
    host[method] = async function (this: unknown, ...args: unknown[]) {
      host[method] = original;
      const result = await original.apply(this, args);
      reached();
      await opened;
      return result;
    };
    return { release, hit };
  }

  /** Holds the next `dataSource.transaction` before it starts. */
  function gateNextTransaction() {
    const original = ds.transaction.bind(ds) as (...args: unknown[]) => Promise<unknown>;
    let release!: () => void;
    const opened = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const hit = new Promise<void>((r) => (reached = r));
    (ds as unknown as { transaction: unknown }).transaction = async (...args: unknown[]) => {
      (ds as unknown as { transaction: unknown }).transaction = original;
      reached();
      await opened;
      return original(...args);
    };
    return { release, hit };
  }

  const positions = async (boardId: string) =>
    (await ds.query(
      `SELECT id, title, column_id, position FROM cards WHERE board_id = $1 ORDER BY column_id, position`,
      [boardId],
    )) as { id: string; title: string; column_id: string; position: number }[];

  const expectDensePositions = (rows: { column_id: string; position: number }[]) => {
    const byColumn = new Map<string, number[]>();
    for (const row of rows) byColumn.set(row.column_id, [...(byColumn.get(row.column_id) ?? []), row.position]);
    for (const list of byColumn.values()) expect(list).toEqual(list.map((_, i) => i));
  };

  beforeAll(async () => {
    app = await createTestApp();
    ds = app.get(DataSource);
    server = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('C-1: an edit that overlaps a move keeps the move', () => {
    it('PATCH /cards/:id does not write back the column and position read before a move', async () => {
      const u = await registerUser(app, 'c1');
      const b = await createBoard(app, u);
      const [a, bcol] = b.columns;
      const c0 = await createCard(app, u, a.id, 'c0');
      await createCard(app, u, a.id, 'c1');
      await createCard(app, u, bcol.id, 'd0');

      const gate = gateNext(app.get(BoardAccessService), 'requireEditor');
      const patch = request(server)
        .patch(`${PREFIX}/cards/${c0.id}`)
        .set(bearer(u))
        .send({ title: 'renamed' })
        .then((r) => r);
      await gate.hit;
      const move = await request(server)
        .patch(`${PREFIX}/cards/${c0.id}/move`)
        .set(bearer(u))
        .send({ columnId: bcol.id, position: 1 });
      expect(move.status).toBe(200);
      gate.release();
      const patched = await patch;
      expect(patched.status).toBe(200);
      expect(patched.body).toMatchObject({ title: 'renamed', columnId: bcol.id, position: 1 });

      const rows = await positions(b.id);
      expect(rows.find((r) => r.id === c0.id)).toMatchObject({ column_id: bcol.id, position: 1 });
      expectDensePositions(rows);
    });

    it('PUT /cards/:id/assignee does not write back the column read before a move', async () => {
      const u = await registerUser(app, 'c1a');
      const b = await createBoard(app, u);
      const [a, bcol] = b.columns;
      const c0 = await createCard(app, u, a.id, 'c0');
      await createCard(app, u, a.id, 'c1');

      const gate = gateNext(app.get(BoardAccessService), 'requireEditor');
      const assign = request(server)
        .put(`${PREFIX}/cards/${c0.id}/assignee`)
        .set(bearer(u))
        .send({ assigneeId: u.id })
        .then((r) => r);
      await gate.hit;
      await request(server)
        .patch(`${PREFIX}/cards/${c0.id}/move`)
        .set(bearer(u))
        .send({ columnId: bcol.id, position: 0 })
        .expect(200);
      gate.release();
      expect((await assign).status).toBe(200);

      const rows = await positions(b.id);
      expect(rows.find((r) => r.id === c0.id)).toMatchObject({ column_id: bcol.id, position: 0 });
      expectDensePositions(rows);
    });

    it('PATCH /columns/:id does not write back the position read before a reorder', async () => {
      const u = await registerUser(app, 'c1c');
      const b = await createBoard(app, u);
      const first = b.columns[0];

      const gate = gateNext(app.get(BoardAccessService), 'requireAdmin');
      const rename = request(server)
        .patch(`${PREFIX}/columns/${first.id}`)
        .set(bearer(u))
        .send({ title: 'Renamed' })
        .then((r) => r);
      await gate.hit;
      await request(server)
        .patch(`${PREFIX}/columns/${first.id}/reorder`)
        .set(bearer(u))
        .send({ position: 2 })
        .expect(200);
      gate.release();
      expect((await rename).status).toBe(200);

      const cols = (await ds.query(
        `SELECT id, title, position FROM columns WHERE board_id = $1 ORDER BY position`,
        [b.id],
      )) as { id: string; title: string; position: number }[];
      expect(cols.map((c) => c.position)).toEqual(cols.map((_, i) => i));
      expect(cols.find((c) => c.id === first.id)).toMatchObject({ title: 'Renamed', position: 2 });
    });

    it('PATCH /boards/:id keeps a field another request changed meanwhile', async () => {
      const u = await registerUser(app, 'c1b');
      const b = await createBoard(app, u);

      // Held after the board row was read (before the fix: read, then `save` of every field).
      const gate = gateNext(app.get(getRepositoryToken(BoardEntity)), 'findOne');
      const first = request(server)
        .patch(`${PREFIX}/boards/${b.id}`)
        .set(bearer(u))
        .send({ title: 'New title' })
        .then((r) => r);
      await gate.hit;
      await request(server)
        .patch(`${PREFIX}/boards/${b.id}`)
        .set(bearer(u))
        .send({ description: 'New description' })
        .expect(200);
      gate.release();
      expect((await first).status).toBe(200);

      const [row] = (await ds.query(`SELECT title, description FROM boards WHERE id = $1`, [
        b.id,
      ])) as { title: string; description: string }[];
      expect(row).toEqual({ title: 'New title', description: 'New description' });
    });
  });

  it('C-2: two concurrent label attaches keep both labels', async () => {
    const u = await registerUser(app, 'c2');
    const b = await createBoard(app, u);
    const card = await createCard(app, u, b.columns[0].id);
    const label = async (name: string) =>
      (
        await request(server)
          .post(`${PREFIX}/boards/${b.id}/labels`)
          .set(bearer(u))
          .send({ name })
          .expect(201)
      ).body as { id: string };
    const l1 = await label('one');
    const l2 = await label('two');

    const gate = gateNext(app.get(BoardAccessService), 'requireEditor');
    const first = request(server)
      .put(`${PREFIX}/cards/${card.id}/labels/${l1.id}`)
      .set(bearer(u))
      .then((r) => r);
    await gate.hit;
    await request(server).put(`${PREFIX}/cards/${card.id}/labels/${l2.id}`).set(bearer(u)).expect(200);
    gate.release();
    expect((await first).status).toBe(200);

    const rows = (await ds.query(`SELECT label_id FROM card_labels WHERE card_id = $1`, [
      card.id,
    ])) as { label_id: string }[];
    expect(rows.map((r) => r.label_id).sort()).toEqual([l1.id, l2.id].sort());

    // Attaching again is a no-op, detaching removes exactly one.
    await request(server).put(`${PREFIX}/cards/${card.id}/labels/${l1.id}`).set(bearer(u)).expect(200);
    const detached = await request(server)
      .delete(`${PREFIX}/cards/${card.id}/labels/${l1.id}`)
      .set(bearer(u))
      .expect(200);
    expect(detached.body.labelIds).toEqual([l2.id]);
  });

  it('C-3: an edit that overlaps a reminder run does not cause a second reminder', async () => {
    const u = await registerUser(app, 'c3');
    const b = await createBoard(app, u);
    const card = await createCard(app, u, b.columns[0].id);
    const deadline = new Date(Date.now() + 3600_000).toISOString();
    await request(server).patch(`${PREFIX}/cards/${card.id}`).set(bearer(u)).send({ deadline }).expect(200);
    await request(server)
      .put(`${PREFIX}/cards/${card.id}/assignee`)
      .set(bearer(u))
      .send({ assigneeId: u.id })
      .expect(200);
    const reminders = app.get(DeadlineRemindersService);

    const gate = gateNext(app.get(BoardAccessService), 'requireEditor');
    const patch = request(server)
      .patch(`${PREFIX}/cards/${card.id}`)
      .set(bearer(u))
      .send({ title: 'x', deadline })
      .then((r) => r);
    await gate.hit;
    await reminders.runOnce();
    gate.release();
    expect((await patch).status).toBe(200);
    await reminders.runOnce();

    const [{ n }] = (await ds.query(
      `SELECT count(*)::int n FROM notifications WHERE type = 'deadline.reminder' AND payload->>'cardId' = $1`,
      [card.id],
    )) as { n: number }[];
    expect(n).toBe(1);
  });

  it('C-4: a removed member is unassigned and gets no further deadline reminders', async () => {
    const admin = await registerUser(app, 'c4a');
    const member = await registerUser(app, 'c4m');
    const b = await createBoard(app, admin);
    await ds
      .getRepository(BoardMembershipEntity)
      .insert({ boardId: b.id, userId: member.id, role: 'MEMBER' as never });
    const card = await createCard(app, admin, b.columns[0].id, 'secret title');
    await request(server)
      .put(`${PREFIX}/cards/${card.id}/assignee`)
      .set(bearer(admin))
      .send({ assigneeId: member.id })
      .expect(200);
    await request(server)
      .patch(`${PREFIX}/cards/${card.id}`)
      .set(bearer(admin))
      .send({ deadline: new Date(Date.now() + 3600_000).toISOString() })
      .expect(200);

    await request(server)
      .delete(`${PREFIX}/boards/${b.id}/members/${member.id}`)
      .set(bearer(admin))
      .expect(204);
    await app.get(DeadlineRemindersService).runOnce();

    const [row] = (await ds.query(`SELECT assignee_id FROM cards WHERE id = $1`, [card.id])) as {
      assignee_id: string | null;
    }[];
    expect(row.assignee_id).toBeNull();
    const notifications = await request(server)
      .get(`${PREFIX}/notifications`)
      .set(bearer(member))
      .expect(200);
    expect(notifications.body.items).toHaveLength(0);
  });

  it('C-4: the reminder run skips an assignee who is no longer a member', async () => {
    const admin = await registerUser(app, 'c4r');
    const stranger = await registerUser(app, 'c4s');
    const b = await createBoard(app, admin);
    const card = await createCard(app, admin, b.columns[0].id);
    // An assignment that raced the removal (assign checked membership before it was removed).
    await ds.query(`UPDATE cards SET assignee_id = $1, deadline = now() + interval '1 hour' WHERE id = $2`, [
      stranger.id,
      card.id,
    ]);
    await app.get(DeadlineRemindersService).runOnce();
    const [{ n }] = (await ds.query(
      `SELECT count(*)::int n FROM notifications WHERE recipient_id = $1`,
      [stranger.id],
    )) as { n: number }[];
    expect(n).toBe(0);
  });

  it('SEC-3: a password longer than 72 UTF-8 bytes is rejected on register', async () => {
    const response = await request(server)
      .post(`${PREFIX}/auth/register`)
      .send({ email: `sec3-${Date.now()}@example.com`, password: 'я'.repeat(37), displayName: 'x' });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body.message)).toContain('72 bytes');

    // 72 bytes exactly is fine.
    await request(server)
      .post(`${PREFIX}/auth/register`)
      .send({ email: `sec3b-${Date.now()}@example.com`, password: 'я'.repeat(36), displayName: 'x' })
      .expect(201);
  });

  it('SEC-4: moving a card into a column of another board answers 404 without revealing it', async () => {
    const u = await registerUser(app, 'sec4');
    const other = await registerUser(app, 'sec4o');
    const mine = await createBoard(app, u);
    const foreign = await createBoard(app, other);
    const card = await createCard(app, u, mine.columns[0].id);
    for (const position of [0, 4]) {
      const response = await request(server)
        .patch(`${PREFIX}/cards/${card.id}/move`)
        .set(bearer(u))
        .send({ columnId: foreign.columns[0].id, position });
      expect(response.status).toBe(404);
    }
  });

  it('SEC-10: a removal started by an Admin who is demoted meanwhile is refused', async () => {
    const x = await registerUser(app, 'sec10x');
    const y = await registerUser(app, 'sec10y');
    const m = await registerUser(app, 'sec10m');
    const b = await createBoard(app, x);
    await ds.getRepository(BoardMembershipEntity).insert([
      { boardId: b.id, userId: y.id, role: 'ADMIN' as never },
      { boardId: b.id, userId: m.id, role: 'MEMBER' as never },
    ]);

    const gate = gateNextTransaction();
    const removal = request(server)
      .delete(`${PREFIX}/boards/${b.id}/members/${m.id}`)
      .set(bearer(x))
      .then((r) => r);
    await gate.hit;
    await request(server)
      .patch(`${PREFIX}/boards/${b.id}/members/${x.id}`)
      .set(bearer(y))
      .send({ role: 'MEMBER' })
      .expect(200);
    gate.release();
    expect((await removal).status).toBe(403);
    expect(
      await ds.getRepository(BoardMembershipEntity).exists({ where: { boardId: b.id, userId: m.id } }),
    ).toBe(true);
  });

  it('FE-5: inviting a member creates a board.invited notification for the invitee', async () => {
    const admin = await registerUser(app, 'fe5a');
    const invitee = await registerUser(app, 'fe5i');
    const b = await createBoard(app, admin, 'Invite board');
    await request(server)
      .post(`${PREFIX}/boards/${b.id}/members`)
      .set(bearer(admin))
      .send({ email: invitee.email, role: 'VIEWER' })
      .expect(201);

    const list = await request(server).get(`${PREFIX}/notifications`).set(bearer(invitee)).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({
      type: 'board.invited',
      payload: { boardId: b.id, boardTitle: 'Invite board', role: 'VIEWER', invitedBy: admin.id },
      readAt: null,
    });
  });

  it('P-1: a card move sends at most 12 statements', async () => {
    const u = await registerUser(app, 'p1');
    const b = await createBoard(app, u);
    for (let i = 0; i < 6; i++) await createCard(app, u, b.columns[i % 3].id, `c${i}`);
    const card = await createCard(app, u, b.columns[0].id, 'mover');

    const log: string[] = [];
    const original = PostgresQueryRunner.prototype.query;
    PostgresQueryRunner.prototype.query = function (this: unknown, query: string, ...rest: unknown[]) {
      log.push(query);
      return (original as (...args: unknown[]) => unknown).call(this, query, ...rest) as never;
    } as never;
    try {
      const response = await request(server)
        .patch(`${PREFIX}/cards/${card.id}/move`)
        .set(bearer(u))
        .send({ columnId: b.columns[1].id, position: 0 });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ columnId: b.columns[1].id, position: 0, labelIds: [] });
    } finally {
      PostgresQueryRunner.prototype.query = original;
    }
    // Was 16 (incl. START TRANSACTION/COMMIT and the JWT user lookup).
    expect(log.length).toBeLessThanOrEqual(12);
  });
});
