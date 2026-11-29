import ws from 'k6/ws';
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

export const options = {
  stages: [
    { duration: '30s', target: 200 },
    { duration: '2m', target: 200 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    ws_connect_success: ['rate>0.90'],
    ws_board_join_success: ['rate>0.90'],
    ws_messages_received: ['count>0'],
  },
};

export const wsConnectSuccess = new Rate('ws_connect_success');
export const wsBoardJoinSuccess = new Rate('ws_board_join_success');
export const wsMessagesReceived = new Counter('ws_messages_received');

const REST_BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000') + '/api/v1';
// WebSocket uses the same HTTP port but Socket.IO path, not /api/v1
const WS_BASE = (__ENV.BASE_URL || 'http://localhost:3000').replace(/^http/, 'ws');

export const TEST_USER = {
  email: __ENV.LOAD_TEST_EMAIL || 'loadtest-user@example.com',
  password: __ENV.LOAD_TEST_PASSWORD || 'loadtest-password-123',
};

function authenticate() {
  const res = http.post(`${REST_BASE_URL}/auth/login`, JSON.stringify(TEST_USER), {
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
    wsConnectSuccess.add(false);
    return;
  }

  // Socket.IO v4 WebSocket endpoint with auth token as query parameter
  // The gateway reads token from handshake.auth.token or Authorization header
  const wsUrl = `${WS_BASE}/realtime?token=${encodeURIComponent(token)}`;

  const res = ws.connect(wsUrl, {}, (socket) => {
    socket.on('open', () => {
      wsConnectSuccess.add(true);

      // Send board:join to join a board room
      // boardId should come from test data; here we use a placeholder
      // In practice, load a board first via REST to get a real boardId
      socket.send(JSON.stringify([42, 'board:join', { boardId: __ENV.TEST_BOARD_ID || '00000000-0000-0000-0000-000000000000' }]));

      socket.on('message', (msg) => {
        wsMessagesReceived.add(1);
        try {
          const parsed = JSON.parse(msg);
          // Socket.IO sends [42, eventName, payload]
          if (Array.isArray(parsed) && parsed[1] === 'board:join') {
            wsBoardJoinSuccess.add(parsed[2] && parsed[2].ok === true);
          }
        } catch (e) {
          // ignore parse errors
        }
      });

      socket.on('close', () => {
        wsConnectSuccess.add(false);
      });
    });

    socket.on('error', (e) => {
      wsConnectSuccess.add(false);
    });
  });

  // Hold the connection open for several minutes
  // The socket callbacks above keep the connection alive
  sleep(120);
}
