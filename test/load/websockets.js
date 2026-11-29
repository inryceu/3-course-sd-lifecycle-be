// WebSocket soak: VUS Socket.IO connections to /realtime, each authenticated, joined to its board
// room and held for HOLD while a mover changes cards over REST and the sockets count the events.
// k6 has no Socket.IO client, so the engine.io v4 / socket.io v4 packets are spoken by hand:
//   server "0{...}"            engine.io open        -> send "40/realtime,{token}"  (namespace connect)
//   server "40/realtime,{sid}" namespace connected   -> send "42/realtime,1[board:join,...]"
//   server "43/realtime,1[..]" join ack              server "2" ping -> send "3" pong
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { BASE, API, VUS, RAMP, HOLD, seed, me, rateLimited } from './lib.js';
import http from 'k6/http';

const NS = '/realtime';
const toSeconds = (d) => (d.endsWith('m') ? parseFloat(d) * 60 : parseFloat(d));
const holdSeconds = toSeconds(HOLD);
const rampSeconds = toSeconds(RAMP);

const wsConnected = new Rate('ws_connected');
const wsJoined = new Rate('ws_joined');
const wsUnexpectedClose = new Counter('ws_unexpected_close');
const wsPings = new Counter('ws_pings_answered');
const wsEvents = new Counter('ws_board_events');
const wsConnectTime = new Trend('ws_connect_ms', true);

export const options = {
  scenarios: {
    sockets: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: 1,
      maxDuration: `${Math.ceil(rampSeconds + holdSeconds + 60)}s`,
      exec: 'socket',
    },
    mover: {
      executor: 'constant-vus',
      vus: 1,
      duration: `${Math.ceil(rampSeconds + holdSeconds)}s`,
      exec: 'mover',
    },
  },
  thresholds: {
    ws_connected: ['rate>0.99'],
    ws_joined: ['rate>0.99'],
    ws_unexpected_close: ['count==0'],
    ws_pings_answered: ['count>0'], // the soak outlived at least one heartbeat
    ws_board_events: ['count>0'], // events really reach the joined rooms
    rate_limited: ['count==0'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'max'],
};

export const setup = seed;

export function socket(data) {
  const u = me(data);
  sleep((rampSeconds * (__VU - 1)) / VUS); // spread the connects over the ramp
  const started = Date.now();
  let connected = false;
  let planned = false;
  const url = `${BASE.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`;

  const res = ws.connect(url, null, (s) => {
    s.on('message', (msg) => {
      if (msg[0] === '0') {
        s.send(`40${NS},${JSON.stringify({ token: u.token })}`);
      } else if (msg === '2') {
        s.send('3');
        wsPings.add(1);
      } else if (msg.startsWith(`40${NS}`)) {
        connected = true;
        wsConnected.add(true);
        wsConnectTime.add(Date.now() - started);
        s.send(`42${NS},1${JSON.stringify(['board:join', { boardId: u.boardId }])}`);
        s.setTimeout(() => {
          planned = true;
          s.close();
        }, holdSeconds * 1000);
      } else if (msg.startsWith(`44${NS}`)) {
        wsConnected.add(false); // connect_error, e.g. unauthorized
        planned = true;
        s.close();
      } else if (msg.startsWith(`43${NS},1`)) {
        wsJoined.add(msg.includes('"ok":true'));
      } else if (msg.startsWith(`42${NS},["card.`)) {
        wsEvents.add(1);
      }
    });
    s.on('close', () => {
      if (!planned) wsUnexpectedClose.add(1);
    });
    s.on('error', () => wsConnected.add(false));
  });
  check(res, { 'ws upgrade 101': (r) => r && r.status === 101 });
  if (!connected) wsConnected.add(false);
}

// One user keeps moving cards on its board so the sockets in that room get events.
export function mover(data) {
  const u = data.users[0];
  const columnId = u.columns[Math.floor(Math.random() * u.columns.length)];
  const cardId = u.cards[Math.floor(Math.random() * u.cards.length)];
  const res = http.patch(`${API}/cards/${cardId}/move`, JSON.stringify({ columnId, position: 0 }), {
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` },
    tags: { name: 'PATCH /cards/:id/move', kind: 'mover' },
  });
  if (res.status === 429) rateLimited.add(1);
  sleep(2);
}
