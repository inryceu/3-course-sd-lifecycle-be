import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

export const options = {
  stages: [
    { duration: '30s', target: 200 },
    { duration: '1m', target: 200 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<300'],
    move_card_success: ['rate>0.90'],
  },
};

export const moveCardSuccess = new Rate('move_card_success');
export const moveCardDuration = new Trend('move_card_duration');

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

function getBoardAndCard(token) {
  const headers = { Authorization: `Bearer ${token}` };

  const listRes = http.get(`${BASE_URL}/boards`, { headers });
  if (listRes.status !== 200) return null;

  try {
    const boards = JSON.parse(listRes.body);
    if (boards.length === 0) return null;
    const boardId = boards[0].id;

    const detailRes = http.get(`${BASE_URL}/boards/${boardId}`, { headers });
    if (detailRes.status !== 200) return null;

    const detail = JSON.parse(detailRes.body);
    for (const column of detail.columns || []) {
      for (const card of column.cards || []) {
        return { cardId: card.id, columnId: column.id, boardId };
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

export default function () {
  const token = authenticate();
  if (!token) {
    moveCardSuccess.add(false);
    sleep(1);
    return;
  }

  const target = getBoardAndCard(token);
  if (!target) {
    moveCardSuccess.add(false);
    sleep(1);
    return;
  }

  // PATCH /cards/:cardId/move — move card to a different column of the same board
  const moveRes = http.patch(
    `${BASE_URL}/cards/${target.cardId}/move`,
    JSON.stringify({ columnId: target.columnId, position: 0 }),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
  );

  const ok = check(moveRes, {
    'move card status is 200': (r) => r.status === 200,
    'move card returns card view': (r) => {
      try {
        const body = JSON.parse(r.body);
        return !!body.id && !!body.columnId;
      } catch (e) {
        return false;
      }
    },
  });

  moveCardSuccess.add(ok);
  moveCardDuration.add(moveRes.timings.duration);

  sleep(1);
}
