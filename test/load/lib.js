// Shared helpers for the k6 scripts (see docs/testing/load-test.md).
// Configuration comes from the environment only: BASE_URL, VUS, RAMP, HOLD, USERS, CARDS.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

export const BASE = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
export const API = `${BASE}/api/v1`;
export const VUS = Number(__ENV.VUS || 500);
export const RAMP = __ENV.RAMP || '1m';
export const HOLD = __ENV.HOLD || '3m';
// Number of seeded accounts/boards the VUs are spread over (registrations are throttled, keep it small).
export const USERS = Number(__ENV.USERS || 20);
export const CARDS = Number(__ENV.CARDS || 10);
// SPREAD_CLIENTS=1: send X-Forwarded-For 10.0.<vu> so each VU is its own rate-limit client, as real users
// would be. Only takes effect when k6 talks to the backend directly (one trusted hop, TRUST_PROXY=1);
// nginx appends its own peer address and keeps every VU on one key.
export const SPREAD_CLIENTS = __ENV.SPREAD_CLIENTS === '1';

// Any 429 means the rate limiter, not the app, is being measured: the run must fail (thresholds below).
export const rateLimited = new Counter('rate_limited');

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const clientHeader = () => (SPREAD_CLIENTS ? { 'X-Forwarded-For': `10.0.${(__VU >> 8) & 255}.${__VU & 255}` } : {});
const authHeaders = (token) => ({
  headers: { ...JSON_HEADERS, ...clientHeader(), Authorization: `Bearer ${token}` },
});

function call(method, url, body, token, name, kind) {
  const params = { ...authHeaders(token), tags: { name, kind } };
  const res = http.request(method, url, body ? JSON.stringify(body) : null, params);
  if (res.status === 429) rateLimited.add(1);
  return res;
}

const json = (res) => {
  try {
    return res.json();
  } catch (e) {
    return null;
  }
};

/**
 * Seeds USERS accounts, each with its own board, 3 columns and CARDS cards. Runs once in setup(),
 * so bcrypt cost (register) is not part of the measured traffic. Needs RATE_LIMIT_REGISTER >= USERS.
 * The returned tokens only live in memory for the duration of the run.
 */
export function seed() {
  const run = `${Date.now()}`;
  const users = [];
  for (let u = 0; u < USERS; u++) {
    const reg = call('POST', `${API}/auth/register`, {
      email: `k6-${run}-${u}@example.com`,
      password: `k6-${run}-pw`,
      displayName: `k6 user ${u}`,
    }, null, 'seed', 'seed');
    if (reg.status !== 201) {
      throw new Error(`seed: register #${u} returned ${reg.status} (raise RATE_LIMIT_REGISTER >= USERS and RATE_LIMIT_PER_MINUTE)`);
    }
    const { accessToken: token, user } = json(reg);
    const board = json(call('POST', `${API}/boards`, { title: `k6 board ${run}-${u}` }, token, 'seed', 'seed'));
    const columns = [];
    for (const title of ['Todo', 'Doing', 'Done']) {
      columns.push(json(call('POST', `${API}/boards/${board.id}/columns`, { title }, token, 'seed', 'seed')).id);
    }
    const cards = [];
    for (let c = 0; c < CARDS; c++) {
      cards.push(json(call('POST', `${API}/columns/${columns[0]}/cards`, { title: `card ${c}` }, token, 'seed', 'seed')).id);
    }
    users.push({ email: `k6-${run}-${u}@example.com`, password: `k6-${run}-pw`, token, userId: user.id, boardId: board.id, columns, cards });
  }
  return { users };
}

export const me = (data) => data.users[(__VU - 1) % data.users.length];

// ---- journeys (every iteration ends with think time) ----

export function loginJourney(data) {
  const u = me(data);
  const res = call('POST', `${API}/auth/login`, { email: u.email, password: u.password }, null, 'login', 'login');
  check(res, { 'login 200 with token': (r) => r.status === 200 && !!json(r)?.accessToken });
  sleep(1 + Math.random() * 2);
}

export function loadBoardJourney(data) {
  const u = me(data);
  const list = call('GET', `${API}/boards`, null, u.token, 'GET /boards', 'typical');
  check(list, { 'boards list 200': (r) => r.status === 200 && Array.isArray(json(r)) });
  const detail = call('GET', `${API}/boards/${u.boardId}`, null, u.token, 'GET /boards/:id', 'typical');
  check(detail, { 'board detail 200 with seeded columns': (r) => r.status === 200 && json(r)?.columns?.length >= 3 });
  sleep(1 + Math.random() * 2);
}

export function moveCardJourney(data) {
  const u = me(data);
  const cardId = u.cards[Math.floor(Math.random() * u.cards.length)];
  const columnId = u.columns[Math.floor(Math.random() * u.columns.length)];
  const res = call('PATCH', `${API}/cards/${cardId}/move`, { columnId, position: 0 }, u.token, 'PATCH /cards/:id/move', 'typical');
  check(res, { 'move 200': (r) => r.status === 200 && json(r)?.columnId === columnId });
  sleep(1 + Math.random() * 2);
}

// ---- options ----

/** Ramp to VUS over RAMP, hold for HOLD, ramp down. Thresholds fail the run (non-zero exit). */
export function options(extra = {}) {
  return {
    scenarios: {
      load: {
        executor: 'ramping-vus',
        startVUs: 0,
        stages: [
          { duration: RAMP, target: VUS },
          { duration: HOLD, target: VUS },
          { duration: '15s', target: 0 },
        ],
        gracefulRampDown: '15s',
      },
    },
    thresholds: {
      // NFR-PERF-2: typical API requests (list/detail/move), login is judged separately (bcrypt).
      'http_req_duration{kind:typical}': ['p(95)<300'],
      'http_req_duration{kind:login}': ['p(95)<1000'],
      'http_req_failed{kind:typical}': ['rate<0.01'],
      checks: ['rate>0.99'],
      rate_limited: ['count==0'],
      ...extra,
    },
    summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'max'],
  };
}
