# BoardSync load test (T-53, NFR-PERF-2, NFR-SCA-1)

k6 scripts under `test/load/` measure REST latency and a WebSocket soak against a running stack.
They are run by hand, never in CI (500 virtual users would take a CI runner down and prove nothing about production).

## Status of the results

| Run | Done | Where |
|---|---|---|
| Smoke (10 VUs / 20 sockets, below) | yes | one developer laptop, full compose stack |
| Full run (500 VUs, 500 sockets held for minutes) | not yet | needs a machine that can host the stack and k6; record it in the table at the end |

The smoke numbers show that the scripts work end to end; they are not capacity evidence. A laptop that runs the whole stack (database, backend, nginx and the load generator) does not represent production capacity.

## Scripts

| Script | What it does |
|---|---|
| `login.js` | `POST /auth/login` with a seeded account |
| `load-board.js` | `GET /boards`, `GET /boards/:id` |
| `move-card.js` | `PATCH /cards/:id/move` to a random column of the VU's board |
| `mixed.js` | per iteration: 10 % login, 60 % load board, 30 % move card |
| `websockets.js` | Socket.IO soak: connect, join a board room, answer pings, count room events while one VU moves cards |
| `lib.js` | shared seeding, journeys, options and thresholds |

Behaviour common to all scripts:

- **Seeding.** `setup()` registers `USERS` accounts (default 20), each with its own board, three extra columns and `CARDS` cards (default 10), and VUs are spread over them. Tokens stay in memory. Accounts are named `k6-<timestamp>-<n>@example.com`; nothing is hard-coded, nothing is written to disk.
- **Ramp.** `ramping-vus`: `RAMP` up to `VUS`, `HOLD` at `VUS`, 15 s down. Defaults: `VUS=500 RAMP=1m HOLD=3m`. Every iteration ends with 1-3 s think time.
- **Thresholds (a breach exits non-zero):**
  - `http_req_duration{kind:typical}` p95 < 300 ms (list, detail and move; NFR-PERF-2)
  - `http_req_duration{kind:login}` p95 < 1000 ms (bcrypt, judged separately, so it cannot hide or fake the typical figure)
  - `http_req_failed{kind:typical}` < 1 %, `checks` > 99 %
  - `rate_limited` count == 0: any 429 means the rate limiter was measured, not the app
  - WebSocket: `ws_connected` and `ws_joined` > 99 %, `ws_unexpected_close` == 0, `ws_pings_answered` > 0, `ws_board_events` > 0. The count-based ones also fail an empty run (a Rate threshold passes with zero samples).
- **Configuration** (environment only): `BASE_URL` (default `http://localhost:3000`; give the web origin, e.g. `http://localhost:8080`, to go through nginx), `VUS`, `RAMP`, `HOLD`, `USERS`, `CARDS`.

## Rate limits and the single-client problem

Production limits are 100 requests/min per client, 10 logins and 5 registrations per 5 minutes (`src/config/rate-limits.ts`). Every k6 VU comes from one address, and behind nginx with `TRUST_PROXY` it is still one forwarded client, so the defaults would answer 429 within seconds and the test would measure the limiter. For the test stack raise them above the run's request rate, for example for 500 VUs:

```bash
RATE_LIMIT_PER_MINUTE=100000 RATE_LIMIT_LOGIN=10000 RATE_LIMIT_REGISTER=1000 pnpm start:prod
```

`RATE_LIMIT_REGISTER` must be at least `USERS` (seeding registers that many accounts), `RATE_LIMIT_LOGIN` at least the number of logins in the run. Do not commit raised values to `.env.dev`; production defaults stay as they are. The scripts fail the run on any 429.

## How to run

Start the stack (for example `docker compose --env-file .env.full -f docker-compose.full.yml up --build` with the limits above in `.env.full`, see the compose file header) or `pnpm start:prod` against a database. k6 can be installed locally (`k6 run ...`) or run from Docker, which needs no install:

```bash
# Smoke: ~45 s, 10 VUs
docker run --rm -v "$PWD/test/load:/scripts:ro" -e BASE_URL=http://host.docker.internal:8080 \
  -e VUS=10 -e RAMP=5s -e HOLD=20s -e USERS=5 grafana/k6 run /scripts/mixed.js

# Smoke soak: 20 sockets held for 60 s
docker run --rm -v "$PWD/test/load:/scripts:ro" -e BASE_URL=http://host.docker.internal:8080 \
  -e VUS=20 -e RAMP=10s -e HOLD=60s -e USERS=5 grafana/k6 run /scripts/websockets.js

# Full: 500 VUs (1 min ramp, 3 min hold) and a 500-socket soak held for 5 min
k6 run -e BASE_URL=http://localhost:8080 test/load/mixed.js
k6 run -e BASE_URL=http://localhost:8080 -e HOLD=5m test/load/websockets.js
```

Single journeys: `login.js`, `load-board.js`, `move-card.js` take the same variables. For a raw export add `--summary-export test/load/results/<name>.json` (git-ignored; it can contain tokens, never commit it).

The Socket.IO protocol is spoken by hand because k6 has no Socket.IO client: connect to `/socket.io/?EIO=4&transport=websocket`, answer the engine.io open packet with `40/realtime,{"token":...}`, join with `42/realtime,1["board:join",{boardId}]`, answer the server's `2` ping with `3`.

## Smoke results (verified run, default code, 29 Nov)

Environment: Windows 11, Intel Core i5-13500H (12 cores / 16 threads), 16 GB RAM; full compose stack (PostgreSQL 16, backend on Node 22, nginx) and k6 v2.4.0 in Docker on the same host; k6 reaching the stack through nginx over localhost; `BCRYPT_ROUNDS=10`; rate limits raised as above.

| Script | Load | typical p95 | login p95 | failed / 429 | Thresholds |
|---|---|---|---|---|---|
| `mixed.js` | 10 VUs, 5 s ramp, 20 s hold, 5 accounts | 31 ms | 106 ms | 0 % / 0 | pass |
| `login.js` | same | n/a | 101 ms | 0 % / 0 | pass |
| `load-board.js` | same | 20 ms | n/a | 0 % / 0 | pass |
| `move-card.js` | same | 40 ms | n/a | 0 % / 0 | pass |

`websockets.js`: 20 sockets, 10 s ramp, 60 s hold, 5 accounts.

| Metric | Value |
|---|---|
| connected / joined | 20 / 20 (100 %) |
| connect time | p95 20 ms |
| pings answered (25 s heartbeat) | 40 |
| unexpected closes | 0 |
| room events received | 149 |

## Full-run results (to be recorded)

| Date | Machine | VUs | typical p95 | login p95 | failed % | sockets held / hold time | Notes |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

If the machine cannot reach 500, run the highest VU count it can hold and state it here as the measured ceiling (Risk R7); the script's thresholds apply unchanged.

## Bottleneck candidates (from reading the code, not yet measured)

Each of these is a hypothesis for the full run; the owner raises a ticket for every one the full run confirms. No ticket exists yet.

| # | Area | Candidate | What to look at in the full run |
|---|---|---|---|
| 1 | Card move | `lockBoard()` in `cards.service.ts` takes a pessimistic write lock on the board row, so moves on one board are serialised | `move` p95 with `USERS` small (many VUs per board) vs large |
| 2 | Board load | `get()` in `boards.service.ts` loads `columns -> cards -> labels` with several round trips | `GET /boards/:id` p95 as `CARDS` grows |
| 3 | Login | bcrypt (10 rounds) is CPU bound; it is expected to dominate the login p95 and is why login has its own threshold. `BCRYPT_ROUNDS` stays at 10 or more | login p95 against its threshold |
| 4 | Realtime | Socket.IO runs in the Node event loop with a JWT check on each connect | `ws_connect_ms` and missed pings at 500 sockets |
