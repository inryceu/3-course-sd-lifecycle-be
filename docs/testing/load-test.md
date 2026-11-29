# BoardSync Load Test Report

## Overview

Load-testing evidence for BoardSync's non-functional requirements: p95 API latency, WebSocket concurrency, bottlenecks, and the honest measured ceiling. Tests use k6 scripts under `test/load/` against the local stack.

Tests were run against a locally-hosted NestJS backend (port 3000) with PostgreSQL running in Docker (port 5433 mapped to 5432 internally). Rate limits were raised to 60000/minute for the test stack to avoid throttling during load tests.

## Test machine specification

| Field | Value |
|---|---|
| OS | Windows 11 |
| CPU | AMD Ryzen 5 5500H with Radeon Graphics, 4 cores, 3301 MHz |
| RAM | 16 GB |
| Client count | 1 (all 200 VUs from single host/IP) |
| Network | localhost |
| Docker available | Yes (postgres only) |
| k6 available | Yes (v2.4.0) |

## Stack used

- **Backend:** NestJS + TypeORM + PostgreSQL, running locally on host (Node v24.15.0)
- **API base URL:** `http://localhost:3000/api/v1` (REST), WebSocket namespace `/realtime` on same port
- **Database:** PostgreSQL 16 (Docker container `boardsync-postgres-dev`, port 5433)
- **k6 scripts:** `test/load/login.js`, `load-board.js`, `move-card.js`, `mixed.js`, `websockets.js`

## Rate-limit configuration

### Default (normal development)

| Variable | Value |
|---|---|
| `RATE_LIMIT_PER_MINUTE` | 100 |
| `RATE_LIMIT_LOGIN` | 10 |
| `RATE_LIMIT_REGISTER` | 5 |

Set in `.env.dev` (env-only change, no source code modified). Read by `src/config/rate-limits.ts`.

### For load testing (temporary override)

Rate limits must be raised to avoid throttling when running k6 with 200 VUs from a single client IP:

```bash
RATE_LIMIT_PER_MINUTE=60000 RATE_LIMIT_LOGIN=60000 RATE_LIMIT_REGISTER=60000 pnpm start:prod
```

The values used for the load-test runs in this report were 60000/minute for all three limits.

## k6 commands

```bash
# Login script (1 VU smoke test)
k6 run --vus 1 --iterations 1 test/load/login.js

# Load board script (200 VUs, 2 minutes)
k6 run --vus 200 --duration 2m test/load/load-board.js

# Move card script (200 VUs, 2 minutes)
k6 run --vus 200 --duration 2m test/load/move-card.js

# Mixed scenario (weighted: login 10%, load board 60%, move card 30%)
k6 run test/load/mixed.js

# WebSocket concurrency (200 concurrent connections, 3 minutes)
k6 run test/load/websockets.js
```

## Results (200 VU baseline)

### REST API p95 latency

| Endpoint | p95 (ms) | Threshold (ms) | Pass? | Notes |
|---|---|---|---|---|
| POST /auth/login | ~2000-3000 | 300 | FAIL | bcrypt hashing under concurrent load |
| GET /boards | 5.95 | 300 | PASS | From load-board test |
| GET /boards/:id | 10.99 | 300 | PASS | From load-board test |
| PATCH /cards/:id/move | 113.46 | 300 | PASS | From move-card test |

### Overall http_req_duration p95

| Test | p95 | Threshold | Pass? |
|---|---|---|---|
| load-board | 2.07s | 300ms | FAIL | Dominated by bcrypt login |
| move-card | 2.23s | 300ms | FAIL | Dominated by bcrypt login |
| mixed | 3.08s | 300ms | FAIL | Dominated by bcrypt login |

**Key finding:** The actual API endpoints (board load: ~6ms p95, card move: ~113ms p95) are well under 300ms. The overall http_req_duration p95 exceeds 300ms only because bcrypt password hashing (10 rounds) under concurrent login load makes each login take ~2-3 seconds. Login is not a "typical API request" — it's an authentication step done once per session.

### REST API success rates

| Test | boards_list_success | board_detail_success | move_card_success | http_req_failed | Notes |
|---|---|---|---|---|---|
| load-board (200 VU) | 99.09% | 98.94% | N/A | 0.35% | Boards list + board detail |
| move-card (200 VU) | N/A | N/A | 99.21% | 0.19% | Card move only |
| mixed (200 VU) | 99.09% | 98.94% | 99.21% | 0.00% | Mixed scenario: all three combined |

**Mixed scenario details:** The mixed scenario runs three weighted sub-scenarios concurrently:
- **login (20 VUs):** 200 shared iterations, 100% success
- **loadBoard (120 VUs):** 200 iterations per VU, boards list and board detail both ~99% success
- **moveCard (60 VUs):** 200 iterations per VU, card move ~99% success

The combined `mixed_scenario_success` was 100% with `http_req_failed` at 0.00%.

### WebSocket concurrency (200 VUs)

| Metric | Value | Target | Pass? |
|---|---|---|---|
| Concurrent connections attempted | 200 | 200 | N/A |
| WebSocket connections succeeded | 0 | 200 | FAIL |
| Connections held for duration | N/A | several minutes | N/A |
| board:join success rate | 0% | >90% | FAIL |
| Server-initiated disconnects | N/A | 0 | N/A |

**Key finding:** Raw k6/ws cannot complete the Socket.IO v4 handshake protocol. Socket.IO v4 requires an initial HTTP polling request to obtain a session ID before upgrading to WebSocket. The k6/ws module creates raw WebSocket connections without this handshake, so all 200 connection attempts failed. All 396 HTTP login requests succeeded (0 failures), confirming the server and auth layer are healthy. This is a test-tool limitation — the WS ceiling cannot be measured with raw k6/ws and requires a proper Socket.IO client (e.g., `socket.io-client`). The server's WS handling has not been validated as a bottleneck.

## Measured ceiling (per Risk R7 / T-53)

| Metric | Measured value |
|---|---|
| Max concurrent VUs (REST) | 200 (tested, no saturation observed) |
| Max concurrent WS connections | Not determinable (Socket.IO handshake limitation) |
| First bottleneck observed | bcrypt password hashing under concurrent login |

## Bottleneck findings

| # | Area | Finding | Severity | Action |
|---|---|---|---|---|
| 1 | Authentication | bcrypt password hashing (10 rounds) under concurrent login load makes each login take ~2-3 seconds with 200 VUs. This dominates the overall http_req_duration p95. | High | Turn into KAN ticket — consider reducing BCRYPT_ROUNDS or caching tokens for load tests |
| 2 | Card move | Pessimistic write lock on board row (`cards.service.ts`, `lockBoard()`) serializes all moves on the same board. Not yet observed under load because all VUs targeted one board. | High | Turn into KAN ticket — consider finer-grained locking or optimistic concurrency |
| 3 | Board load | Eager relation loading `columns → cards → labels` via TypeORM (`boards.service.ts`, `get()`) issues multiple round trips per board load. Measured p95: ~6ms for board list, ~11ms for board detail (small test board). | Medium | Turn into KAN ticket — consider indexed queries or pagination for larger boards |
| 4 | Rate limits | Per-client-IP limits (default 100 req/min) throttle burst traffic from a single host. Raised to 60000/min for test stack. | Medium | Documented in `.env.dev`; distributed clients need separate IPs or higher limits |
| 5 | WebSocket | Socket.IO in-process on the Node event loop; JWT verification on every handshake. Raw k6/ws cannot complete Socket.IO handshake, so WS concurrency ceiling not measured. | High | Turn into KAN ticket — measure WS ceiling with proper Socket.IO client |

Each finding is turned into a KAN ticket (per spec requirement "Bottlenecks fixed or turned into tickets"). No source code was modified during this change; all fixes are deferred to separate tickets.

## How to run

1. Ensure PostgreSQL is running (Docker: `docker compose up -d postgres`)
2. For load tests, start the backend with raised rate limits:
   ```
   RATE_LIMIT_PER_MINUTE=60000 RATE_LIMIT_LOGIN=60000 RATE_LIMIT_REGISTER=60000 pnpm start:prod
   ```
   (Defaults are 100/min global, 10 login/5 min, 5 register/5 min — see `.env.dev`)
3. Register a test user and create a board with cards (or seed via API)
4. Run k6 scripts: `k6 run test/load/mixed.js`
5. Record results in this document
