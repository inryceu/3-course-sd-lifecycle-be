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
    boards_list_success: ['rate>0.95'],
    board_detail_success: ['rate>0.95'],
  },
};

export const boardsListSuccess = new Rate('boards_list_success');
export const boardDetailSuccess = new Rate('board_detail_success');
export const boardListDuration = new Trend('boards_list_duration');
export const boardDetailDuration = new Trend('board_detail_duration');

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

export default function () {
  const token = authenticate();
  if (!token) {
    boardsListSuccess.add(false);
    boardDetailSuccess.add(false);
    sleep(1);
    return;
  }

  const headers = { Authorization: `Bearer ${token}` };

  // GET /boards — list boards the user belongs to
  const listRes = http.get(`${BASE_URL}/boards`, { headers });
  const listOk = check(listRes, {
    'boards list status is 200': (r) => r.status === 200,
    'boards list returns array': (r) => {
      try {
        return Array.isArray(JSON.parse(r.body));
      } catch (e) {
        return false;
      }
    },
  });
  boardsListSuccess.add(listOk);
  boardListDuration.add(listRes.timings.duration);

  let boardId = null;
  if (listOk) {
    try {
      const boards = JSON.parse(listRes.body);
      if (boards.length > 0) {
        boardId = boards[0].id;
      }
    } catch (e) {
      // ignore
    }
  }

  // GET /boards/:boardId — load board detail with columns and cards
  if (boardId) {
    const detailRes = http.get(`${BASE_URL}/boards/${boardId}`, { headers });
    const detailOk = check(detailRes, {
      'board detail status is 200': (r) => r.status === 200,
      'board detail has columns': (r) => {
        try {
          const body = JSON.parse(r.body);
          return Array.isArray(body.columns);
        } catch (e) {
          return false;
        }
      },
    });
    boardDetailSuccess.add(detailOk);
    boardDetailDuration.add(detailRes.timings.duration);
  } else {
    boardDetailSuccess.add(false);
  }

  sleep(1);
}
