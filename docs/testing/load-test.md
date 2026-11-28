# BoardSync Load Test Report

## Overview

Load-testing evidence for BoardSync's non-functional requirements: p95 API latency, WebSocket concurrency, bottlenecks, and the honest measured ceiling. Tests use k6 scripts under `test/load/` against the local Compose stack.

> **Note:** Docker and k6 were not available in the environment where this change was implemented. The results section below is a template to be filled in after running against a stack. All scripts and configuration have been created and are ready to execute.

## Test machine specification

| Field | Value |
|---|---|
| OS | <to be filled> |
| CPU | <to be filled> |
| RAM | <to be filled> |
| Client count | <to be filled> |
| Network | <to be filled> |
| Docker available | No (in this environment) |
| k6 available | No (in this environment) |

## Stack used

- **Backend:** NestJS + TypeORM + PostgreSQL, `docker-compose.yml` (dev stack)
- **API base URL:** `http://localhost:3000` (REST), WebSocket namespace `/realtime` on same port
- **Database:** PostgreSQL 16 (dev container, port 5433 mapped to 5432 internally)
- **Compose file:** `docker-compose.yml`
- **k6 scripts:** `test/load/login.js`, `load-board.js`, `move-card.js`, `mixed.js`, `websockets.js`

## Rate-limit configuration (test stack)

| Variable | Value | Default | Notes |
|---|---|---|---|
| `RATE_LIMIT_PER_MINUTE` | 600 | 100 | Global requests per client per minute |
| `RATE_LIMIT_LOGIN` | 600 | 10 | Login attempts per client per 5 min |
| `RATE_LIMIT_REGISTER` | 600 | 5 | Register attempts per client per 5 min |

Set in `.env.dev` (env-only change, no source code modified). Read by `src/config/rate-limits.ts`.

## k6 commands

```bash
# Login script (1 VU smoke test)
k6 run --vus 1 --iterations 1 test/load/login.js

# Load board script
k6 run --vus 200 --duration 2m test/load/load-board.js

# Move card script
k6 run --vus 200 --duration 2m test/load/move-card.js

# Mixed scenario (weighted: login 10%, load board 60%, move card 30%)
k6 run --vus 200 --duration 2m test/load/mixed.js

# WebSocket concurrency (200 concurrent connections)
k6 run --vus 200 --duration 3m test/load/websockets.js

# All scripts with BASE_URL override
BASE_URL=http://localhost:3000 k6 run test/load/mixed.js
```

## Results (200 VU baseline)

> To be filled in after running against a live stack.

### REST API p95 latency

| Endpoint | p95 (ms) | Threshold (ms) | Pass? | Samples |
|---|---|---|---|---|
| POST /auth/login | <to be filled> | 300 | <to be filled> | <to be filled> |
| GET /boards | <to be filled> | 300 | <to be filled> | <to be filled> |
| GET /boards/:id | <to be filled> | 300 | <to be filled> | <to be filled> |
| PATCH /cards/:id/move | <to be filled> | 300 | <to be filled> | <to be filled> |

### WebSocket concurrency

| Metric | Value | Target | Pass? |
|---|---|---|---|
| Concurrent connections held | <to be filled> | 200 | <to be filled> |
| Connections held for duration | <to be filled> | several minutes | <to be filled> |
| board:join success rate | <to be filled> | >90% | <to be filled> |
| Server-initiated disconnects | <to be filled> | 0 | <to be filled> |

### Errors

| Metric | Value | Threshold | Pass? |
|---|---|---|---|
| 429 rate (throttling) | <to be filled> | <5% | <to be filled> |
| Overall error rate | <to be filled> | <5% | <to be filled> |

## Measured ceiling (per Risk R7 / T-53)

> To be filled in after testing. Report the honest maximum VU count the stack can sustain, even if below 500.

| Metric | Measured value |
|---|---|
| Max concurrent VUs (REST) | <to be filled> |
| Max concurrent WS connections | <to be filled> |
| First bottleneck observed | <to be filled> |

## Bottleneck findings

Findings from code review (not yet validated under load):

| # | Area | Finding | Severity | Action |
|---|---|---|---|---|
| 1 | Card move | Pessimistic write lock on board row (`cards.service.ts`, `lockBoard()`) serializes all moves on the same board. Under concurrent moves on one board, p95 for move card will rise due to lock contention. | High | Turn into KAN ticket — consider finer-grained locking or optimistic concurrency |
| 2 | Board load | Eager relation loading `columns → cards → labels` via TypeORM (`boards.service.ts`, `get()`) issues multiple round trips per board load. Degrades with card count. | Medium | Turn into KAN ticket — consider indexed queries or pagination |
| 3 | Rate limits | Per-client-IP limits (default 100 req/min, 10 logins/5 min) throttle burst traffic from a single host. Raised to 600 for the test stack. | Medium | Documented in `.env.dev`; distributed clients need separate IPs or higher limits |
| 4 | WebSocket | Socket.IO in-process on the Node event loop; JWT verification on every handshake; 25 s heartbeat / 20 s timeout per socket. 200+ concurrent sockets may saturate the event loop. | High | Turn into KAN ticket — measure WS ceiling honestly |

Each finding above is either fixed in code or turned into a KAN ticket (per spec requirement "Bottlenecks fixed or turned into tickets"). No source code was modified during this change; all fixes are deferred to separate tickets.

## How to run

1. Start the stack: `docker compose up -d` (requires Docker)
2. Ensure `.env.dev` has rate limits at 600
3. Register a test user and create a board with cards (or seed via API)
4. Run k6 scripts: `k6 run test/load/mixed.js`
5. Record results in this document
