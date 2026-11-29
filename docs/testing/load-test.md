# BoardSync load test (T-53, NFR-PERF-2, NFR-SCA-1)

k6 scripts under `test/load/` measure REST latency and a WebSocket soak against a running stack.
They are run by hand, never in CI (500 virtual users would take a CI runner down and prove nothing about production).

## Status of the results

| Run | Done | Where |
|---|---|---|
| Smoke (10 VUs / 20 sockets, below) | yes | one developer laptop, full compose stack |
| Full run (500 VUs, 500 sockets held for 5 min) | yes, 29 Nov (T-61 / KAN-72) | same laptop as the smoke run; results in "Full-run results" below |

The smoke numbers show that the scripts work end to end; they are not capacity evidence. The full run was made on the same laptop: the stack and the load generator share one machine, so its numbers are a lower bound for a dedicated server, not a production capacity figure.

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
- **Configuration** (environment only): `BASE_URL` (default `http://localhost:3000`; give the web origin, e.g. `http://localhost:8080`, to go through nginx), `VUS`, `RAMP`, `HOLD`, `USERS`, `CARDS`, `SPREAD_CLIENTS` (see below).

## Rate limits and the single-client problem

Production limits are 100 requests/min per client, 10 logins and 5 registrations per 5 minutes (`src/config/rate-limits.ts`). Every k6 VU comes from one address, and behind nginx with `TRUST_PROXY` it is still one forwarded client, so the defaults would answer 429 within seconds and the test would measure the limiter. For the test stack raise them above the run's request rate, for example for 500 VUs:

```bash
RATE_LIMIT_PER_MINUTE=100000 RATE_LIMIT_LOGIN=10000 RATE_LIMIT_REGISTER=1000 pnpm start:prod
```

`RATE_LIMIT_REGISTER` must be at least `USERS` (seeding registers that many accounts), `RATE_LIMIT_LOGIN` at least the number of logins in the run. Do not commit raised values to `.env.dev`; production defaults stay as they are. The scripts fail the run on any 429.

**One client or 500 clients.** At 500 VUs `mixed.js` sends about 300 requests/s (18 000/min) and about 25 logins/s, so through nginx every VU shares one rate-limit key and even raised limits (for example the team stack's 10 000/min and 1 000 logins per 5 min) answer 429 within a minute. Real users come from different addresses. `SPREAD_CLIENTS=1` makes each VU send `X-Forwarded-For: 10.0.<x>.<y>` derived from the VU number; the backend (with `TRUST_PROXY=1`) then counts every VU as its own client, exactly as for 500 browsers behind nginx. It only works when k6 talks to the backend directly (one trusted hop): nginx appends its own peer address and keeps one key. So a spread run bypasses nginx, and its REST latencies leave out the nginx hop (a proxy hop on the same host; not measured separately). The WebSocket soak, which makes few HTTP requests, still goes through nginx.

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

# What the 29 Nov full run used: k6 on the stack's Docker network, REST straight to the backend
docker run --rm --network boardsync-full-network -v "$PWD/test/load:/scripts:ro"   -e BASE_URL=http://backend:3000 -e SPREAD_CLIENTS=1 grafana/k6 run /scripts/mixed.js
docker run --rm --network boardsync-full-network -v "$PWD/test/load:/scripts:ro"   -e BASE_URL=http://frontend:80 -e HOLD=5m grafana/k6 run /scripts/websockets.js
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

## Full-run results (29 Nov, T-61 / KAN-72)

Environment: the smoke machine above (Windows 11, i5-13500H 16 threads, 16 GB RAM; Docker Desktop with 16 CPUs and 12.7 GB), the team's running `boardsync-full` stack built from `dev` `1d3dc68` (backend on Node 22.23, one process; PostgreSQL 16; nginx), `BCRYPT_ROUNDS=10`, stack rate limits 10 000/min, login 1 000 and register 1 000 per 5 min. k6 v2.4.0 (`grafana/k6`) in a container on the stack's Docker network `boardsync-full-network`; default `USERS=20`, `CARDS=10`. During runs 1-3 nothing else ran a load (other containers idle in `docker stats`); during run 4 the host was shared with other activity (another test database container, `rv5561-pg`, peaked at 28 % CPU; other host processes were not sampled), see below. The laptop stayed responsive throughout.

| # | Date (UTC) | Script | Target | Load | typical p95 | login p95 | failed % / 429 | Thresholds |
|---|---|---|---|---|---|---|---|---|
| 1 | 29 Nov 18:27 | `mixed.js` | backend direct, `SPREAD_CLIENTS=1` | **500 VUs**, 1 min ramp, 3 min hold (the default profile) | **465 ms** | 242 ms | 0 % / 0 | **fail** (typical p95 > 300 ms); all others pass |
| 2 | 29 Nov 18:31 | `websockets.js` | through nginx | **500 sockets**, 1 min ramp, **5 min hold**, 1 mover | n/a (mover p95 66 ms) | n/a | 0 % / 0 | pass |
| 3 | 29 Nov 18:37 | `mixed.js` | backend direct, `SPREAD_CLIENTS=1` | 250 VUs, 30 s ramp, 3 min hold | 50 ms | 105 ms | 0 % / 0 | pass |
| 4 | 29 Nov 18:46 | `mixed.js` + per-endpoint thresholds (wrapper, not committed) | backend direct, `SPREAD_CLIENTS=1` | 500 VUs, 1 min ramp, 3 min hold | 2.38 s | 1.20 s | 0 % / 0 | fail (typical and login p95); host shared with another test run |

`mixed.js`, 500 VUs (run 1), in detail:

| Metric | Value |
|---|---|
| requests / iterations | 77 871 requests (297 req/s), 48 439 iterations; 77 571 checks, 100 % passed |
| typical (list, detail, move) | avg 163 ms, median 126 ms, p90 362 ms, p95 465 ms, max 1.12 s; 72 757 requests, 0 failed |
| login | avg 134 ms, median 125 ms, p95 242 ms, max 414 ms |
| `docker stats` peak | backend 286 % CPU, 330 MiB; PostgreSQL 124 % CPU, 76 MiB; k6 54 % CPU |

Run 4 repeated run 1 with a wrapper that only adds a display threshold per endpoint name, so k6 prints p95 per endpoint (`--summary-export` only keeps tagged metrics that have a threshold). The host was shared with other, unmeasured, activity during it, so its absolute numbers are worse than run 1 and are not used for the conclusion; the order of the endpoints is the useful part:

| Endpoint (run 4, 500 VUs) | median | p95 | max |
|---|---|---|---|
| `GET /boards` | 232 ms | 2.12 s | 4.39 s |
| `GET /boards/:id` | 351 ms | 3.12 s | 6.29 s |
| `PATCH /cards/:id/move` | 531 ms | 4.37 s | 8.15 s |
| `POST /auth/login` | 198 ms | 1.20 s | 2.45 s |

61 424 requests (235 req/s), 0 failed, 0 rate-limited, 100 % checks; backend peak 311 % CPU. The move is the slowest endpoint (bottleneck candidate 1, the board-row lock: 25 VUs share each of the 20 seeded boards), then the board detail (candidate 2).

At 250 VUs the same mix gave 174 req/s with typical p95 50 ms (median 10 ms). Between 250 and 500 VUs the latency rises steeply while errors stay at zero: requests queue in the single Node process (its CPU use is the highest of all containers), they are not rejected. The knee lies between the two measured levels; it was not narrowed further. Runs 1 and 4 also show how unstable the latency is at 500 VUs on a shared laptop (typical p95 465 ms vs 2.38 s): the system is saturated there.

`websockets.js`, 500 sockets: 500 / 500 connected and joined (100 %), connect time p95 11 ms (max 34 ms), held 5 min each, 5 501 pings answered, 0 unexpected closes, 3 836 room events delivered; backend peak 50 % CPU, 189 MiB.

Conclusion for the requirements (on this machine): **NFR-SCA-1** (500 concurrent users) is **partly met**: 500 VUs and 500 held sockets ran with 0 errors and 0 dropped connections, but the system is saturated at that load (latency target missed, see below) and the REST mix and the socket soak were run separately, not together. **NFR-PERF-2** (typical p95 at most 300 ms) is met up to 250 VUs (p95 50 ms) and **not met at 500 VUs** (p95 465 ms in the clean run, 2.38 s with a shared host). The bottleneck candidates below say where to look: the single Node process and the board-row lock on moves; a dedicated server, a second backend instance (needs the Redis adapter for realtime) or a separate load generator are the next steps.

Raw summaries were exported with `--summary-export` outside the repository (they contain nothing secret here, but the rule above stands).

## Bottleneck candidates (from reading the code)

Each of these is a hypothesis; the full run above shows that the backend process saturates first (CPU) between 250 and 500 VUs, but it did not separate the candidates per endpoint. The owner raises a ticket for every one a per-endpoint run confirms. No ticket exists yet.

| # | Area | Candidate | What to look at in the full run |
|---|---|---|---|
| 1 | Card move | `lockBoard()` in `cards.service.ts` takes a pessimistic write lock on the board row, so moves on one board are serialised | `move` p95 with `USERS` small (many VUs per board) vs large |
| 2 | Board load | `get()` in `boards.service.ts` loads `columns -> cards -> labels` with several round trips | `GET /boards/:id` p95 as `CARDS` grows |
| 3 | Login | bcrypt (10 rounds) is CPU bound; it is expected to dominate the login p95 and is why login has its own threshold. `BCRYPT_ROUNDS` stays at 10 or more | login p95 against its threshold |
| 4 | Realtime | Socket.IO runs in the Node event loop with a JWT check on each connect | `ws_connect_ms` and missed pings at 500 sockets |
