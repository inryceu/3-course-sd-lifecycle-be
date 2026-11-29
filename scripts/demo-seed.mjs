#!/usr/bin/env node
// Seeds the demo stack (T-60) through the public REST API, so every value passes the same
// validation as a real client. Only the Jira issue keys are written with SQL: no endpoint sets
// them (they normally come from a Jira import), and the demo must never talk to Jira.
//
//   node scripts/demo-seed.mjs [baseUrl]     # default http://localhost:8095/api/v1
//
// Idempotent: users that exist are logged in, and a board that is already there is left alone.
// Env: DEMO_COMPOSE (the compose command used for the SQL step, set by scripts/demo-up.sh).
import { execFileSync } from 'node:child_process';

const BASE = process.argv[2] ?? process.env.DEMO_API_URL ?? 'http://localhost:8095/api/v1';
const PASSWORD = 'demo-password-2026';
const BOARD_TITLE = 'BoardSync demo - Release 1.0';
const PROJECT_KEY = 'DEMO';

const USERS = {
  olena: { email: 'olena.owner@example.com', displayName: 'Olena Kovalenko' },
  taras: { email: 'taras.dev@example.com', displayName: 'Taras Shevchuk' },
  iryna: { email: 'iryna.qa@example.com', displayName: 'Iryna Bondar' },
  max: { email: 'max.viewer@example.com', displayName: 'Max Melnyk' },
};

async function api(method, path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status} ${text}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function signIn({ email, displayName }) {
  try {
    return await api('POST', '/auth/register', { email, password: PASSWORD, displayName });
  } catch (e) {
    if (e.status !== 409) throw e;
    return api('POST', '/auth/login', { email, password: PASSWORD });
  }
}

function sql(statements) {
  const compose = (process.env.DEMO_COMPOSE ?? '').split(' ').filter(Boolean);
  if (!compose.length) throw new Error('DEMO_COMPOSE is not set (run scripts/demo-up.sh)');
  execFileSync(
    compose[0],
    [
      ...compose.slice(1),
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'boardsync',
      '-d',
      'boardsync',
      '-v',
      'ON_ERROR_STOP=1',
      '-q',
    ],
    { input: statements, stdio: ['pipe', 'inherit', 'inherit'] },
  );
}

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();

const session = {};
for (const [name, user] of Object.entries(USERS)) {
  const auth = await signIn(user);
  session[name] = { token: auth.accessToken, id: auth.user.id };
}
const owner = session.olena.token;

const existing = (await api('GET', '/boards', undefined, owner)).find(
  (b) => b.title === BOARD_TITLE,
);
if (existing) {
  console.log(`demo-seed: board "${BOARD_TITLE}" already exists (${existing.id}); nothing to do (if an earlier run died midway: pnpm demo:down && pnpm demo)`);
  process.exit(0);
}

const board = await api(
  'POST',
  '/boards',
  {
    title: BOARD_TITLE,
    description:
      'Demo board for the v1.0.0 walkthrough. Jira keys are sample data; no Jira site is connected.',
    jiraProjectKey: PROJECT_KEY,
  },
  owner,
);
const col = Object.fromEntries(board.columns.map((c) => [c.title, c.id]));
const review = await api(
  'POST',
  `/boards/${board.id}/columns`,
  { title: 'Review', type: 'IN_PROGRESS', position: 2 },
  owner,
);
col.Review = review.id;

await api(
  'POST',
  `/boards/${board.id}/members`,
  { email: USERS.taras.email, role: 'MEMBER' },
  owner,
);
await api(
  'POST',
  `/boards/${board.id}/members`,
  { email: USERS.iryna.email, role: 'MEMBER' },
  owner,
);
await api('POST', `/boards/${board.id}/members`, { email: USERS.max.email, role: 'VIEWER' }, owner);

const label = {};
for (const [name, color] of [
  ['backend', '#2563eb'],
  ['frontend', '#16a34a'],
  ['bug', '#dc2626'],
  ['devops', '#9333ea'],
]) {
  label[name] = (await api('POST', `/boards/${board.id}/labels`, { name, color }, owner)).id;
}

// [column, title, description, labels, assignee, deadline in days (null = none), Jira key]
const CARDS = [
  [
    'To Do',
    'Export board as CSV',
    'Admins can download all cards of a board.',
    ['backend'],
    'taras',
    10,
    'DEMO-7',
  ],
  ['To Do', 'Dark mode', 'Follow the OS colour scheme.', ['frontend'], null, null, null],
  [
    'To Do',
    'Rotate the webhook secret',
    'Document the rotation in the ops runbook.',
    ['devops'],
    'olena',
    0.5,
    'DEMO-9',
  ],
  [
    'In Progress',
    'Realtime presence avatars',
    'Show who is looking at the board right now.',
    ['frontend'],
    'iryna',
    5,
    'DEMO-4',
  ],
  [
    'In Progress',
    'Fix: card order jumps after a fast double move',
    'Reproduced with two tabs; see the comment thread.',
    ['bug', 'frontend'],
    'taras',
    -1,
    'DEMO-5',
  ],
  [
    'Review',
    'Deadline reminder e-mail copy',
    'Wording reviewed by the PM.',
    ['backend'],
    'iryna',
    3,
    null,
  ],
  [
    'Done',
    'Daily database backup',
    'pg_dump at 03:00 Europe/Kyiv, 7-day retention.',
    ['devops'],
    'olena',
    null,
    'DEMO-1',
  ],
  [
    'Done',
    'Board members panel',
    'Invite, change role, remove.',
    ['frontend', 'backend'],
    'taras',
    null,
    'DEMO-2',
  ],
];

const jiraCards = [];
const cardIds = {};
for (const [column, title, description, labels, assignee, deadline, key] of CARDS) {
  const card = await api(
    'POST',
    `/columns/${col[column]}/cards`,
    {
      title,
      description,
      ...(deadline === null ? {} : { deadline: day(deadline) }),
      ...(assignee ? { assigneeId: session[assignee].id } : {}),
      labelIds: labels.map((l) => label[l]),
    },
    owner,
  );
  cardIds[title] = card.id;
  if (key) jiraCards.push([card.id, key]);
}

const bugCard = cardIds['Fix: card order jumps after a fast double move'];
await api(
  'POST',
  `/cards/${bugCard}/comments`,
  { text: 'Happens only when both moves land within ~100 ms.' },
  session.iryna.token,
);
await api(
  'POST',
  `/cards/${bugCard}/comments`,
  { text: 'Got it, the position update needs the row lock. PR today.' },
  session.taras.token,
);
await api(
  'POST',
  `/cards/${cardIds['Realtime presence avatars']}/comments`,
  { text: 'Design is in the Figma file, page "Board".' },
  session.olena.token,
);
await api(
  'POST',
  `/cards/${cardIds['Deadline reminder e-mail copy']}/comments`,
  { text: 'Approved, ship it.' },
  session.olena.token,
);

// Jira-looking cards: keys only, comments marked as already mirrored. No jira_connections row is
// created, so nothing is ever sent to Atlassian (a move of such a card logs "board not linked").
const values = jiraCards.map(([id, key]) => `('${id}'::uuid, '${key}')`).join(', ');
sql(`BEGIN;
UPDATE cards c SET "jiraIssueKey" = v.key FROM (VALUES ${values}) AS v(id, key) WHERE c.id = v.id;
UPDATE comments SET "syncedToJira" = true WHERE card_id IN (SELECT id FROM cards WHERE board_id = '${board.id}' AND "jiraIssueKey" IS NOT NULL);
COMMIT;
`);

console.log(
  `demo-seed: board "${BOARD_TITLE}" (${board.id}): 4 users, 4 columns, ${CARDS.length} cards ` +
    `(${jiraCards.length} with ${PROJECT_KEY}-* keys), 4 labels, 4 comments`,
);
