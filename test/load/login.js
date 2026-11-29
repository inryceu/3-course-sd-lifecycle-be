import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

export const options = {
  stages: [
    { duration: '30s', target: 200 },
    { duration: '1m', target: 200 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'], // <5% errors
    http_req_duration: ['p(95)<300'], // p95 < 300 ms for typical API requests
    login_success_rate: ['rate>0.95'],
  },
};

// Custom metrics
export const loginSuccessRate = new Rate('login_success_rate');
export const loginCounter = new Counter('logins');

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000') + '/api/v1';

// Shared test user credentials (registered out of band or via setup)
export const TEST_USER = {
  email: __ENV.LOAD_TEST_EMAIL || 'loadtest-user@example.com',
  password: __ENV.LOAD_TEST_PASSWORD || 'loadtest-password-123',
};

export default function () {
  const loginRes = http.post(`${BASE_URL}/auth/login`, JSON.stringify(TEST_USER), {
    headers: { 'Content-Type': 'application/json' },
  });

  const ok = check(loginRes, {
    'login status is 200': (r) => r.status === 200,
    'login body has accessToken': (r) => {
      try {
        const body = JSON.parse(r.body);
        return !!body.accessToken;
      } catch (e) {
        return false;
      }
    },
  });

  loginSuccessRate.add(ok);
  if (ok) {
    loginCounter.add(1);
  }

  sleep(1);
}
