import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';

export const options = {
  scenarios: {
    login: {
      exec: 'loginScenario',
      executor: 'shared-iterations',
      vus: 20,
      iterations: 200,
      maxDuration: '1m',
    },
    loadBoard: {
      exec: 'loadBoardScenario',
      executor: 'per-vu-iterations',
      vus: 120,
      iterations: 200,
      maxDuration: '1m',
    },
    moveCard: {
      exec: 'moveCardScenario',
      executor: 'per-vu-iterations',
      vus: 60,
      iterations: 200,
      maxDuration: '1m',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<300'],
    mixed_scenario_success: ['rate>0.90'],
  },
};

export const mixedScenarioSuccess = new Rate('mixed_scenario_success');

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000') + '/api/v1';

export const TEST_USER = {
  email: __ENV.LOAD_TEST_EMAIL || 'loadtest-user@example.com',
  password: __ENV.LOAD_TEST_PASSWORD || 'loadtest-password-123',
};

function authenticate() {
  const res = http.post(`${BASE_URL}/auth/login`, JSON.stringify(TEST_USER), {
    headers: { 'Content-Type': 'application/json' },
  });
  if (res.status === 200) {
    try {
      return JSON.parse(res.body).accessToken;
    } catch (e) {
      return null;
    }
  }
  return null;
}

export function loginScenario() {
  const token = authenticate();
  const ok = check(
    { token },
    {
      'mixed login success': (t) => t.token !== null,
    },
  );
  mixedScenarioSuccess.add(ok);
}

export function loadBoardScenario() {
  const token = authenticate();
  if (!token) {
    mixedScenarioSuccess.add(false);
    return;
  }

  const headers = { Authorization: `Bearer ${token}` };
  const listRes = http.get(`${BASE_URL}/boards`, { headers });
  const listOk = check(listRes, {
    'mixed boards list 200': (r) => r.status === 200,
  });

  let boardId = null;
  if (listOk) {
    try {
      const boards = JSON.parse(listRes.body);
      if (boards.length > 0) boardId = boards[0].id;
    } catch (e) {
      // ignore
    }
  }

  if (boardId) {
    const detailRes = http.get(`${BASE_URL}/boards/${boardId}`, { headers });
    const detailOk = check(detailRes, {
      'mixed board detail 200': (r) => r.status === 200,
    });
    mixedScenarioSuccess.add(detailOk);
  } else {
    mixedScenarioSuccess.add(listOk);
  }
}

export function moveCardScenario() {
  const token = authenticate();
  if (!token) {
    mixedScenarioSuccess.add(false);
    return;
  }

  const headers = { Authorization: `Bearer ${token}` };

  const listRes = http.get(`${BASE_URL}/boards`, { headers });
  if (listRes.status !== 200) {
    mixedScenarioSuccess.add(false);
    return;
  }

  let cardId = null;
  let columnId = null;
  try {
    const boards = JSON.parse(listRes.body);
    if (boards.length > 0) {
      const detailRes = http.get(`${BASE_URL}/boards/${boards[0].id}`, { headers });
      if (detailRes.status === 200) {
        const detail = JSON.parse(detailRes.body);
        for (const column of detail.columns || []) {
          for (const card of column.cards || []) {
            cardId = card.id;
            columnId = column.id;
            break;
          }
          if (cardId) break;
        }
      }
    }
  } catch (e) {
    // ignore
  }

  if (!cardId || !columnId) {
    mixedScenarioSuccess.add(false);
    return;
  }

  const moveRes = http.patch(
    `${BASE_URL}/cards/${cardId}/move`,
    JSON.stringify({ columnId, position: 0 }),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
  );

  const ok = check(moveRes, {
    'mixed move card 200': (r) => r.status === 200,
  });
  mixedScenarioSuccess.add(ok);
}
