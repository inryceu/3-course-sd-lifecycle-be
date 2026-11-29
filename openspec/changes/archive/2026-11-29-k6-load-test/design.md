# Design

## Context

BoardSync's REST API and WebSocket layer have no load-testing coverage. Existing rate limits (`src/config/rate-limits.ts`) default to 10 logins / 5 min and 100 requests / min per client IP, and are env-tunable. Card moves take a pessimistic write lock on the board row (`cards.service.ts`, `lockBoard()`), serializing moves on the same board. Board load eagerly loads `columns → cards → labels` via TypeORM relations (`boards.service.ts`, `get()`). The WebSocket gateway (`realtime.gateway.ts`) runs Socket.IO namespace `/realtime` on the same HTTP port as REST, with JWT verification on handshake and 25 s heartbeat ping / 20 s timeout.

See proposal.md for motivation and specs/load-testing/spec.md for requirements.

## Goals / Non-Goals

**Goals:**
- k6 scripts for login, load board, move card, and mixed scenario under `test/load/`
- p95 API latency < 300 ms for typical API requests under load
- 500 concurrent WebSocket connections (default; `VUS` parameter) held for several minutes
- `docs/testing/load-test.md` with test-machine spec, stack, k6 commands, results, bottlenecks
- Rate limits raised via env for the test stack (no code change); any 429 fails the run

**Non-Goals:**
- Modifying production source code to fix bottlenecks during this change
- Reaching exactly 500 VUs if the measured ceiling is lower (honest ceiling reporting per Risk R7 / T-53)
- Jira sync load testing (outbound Jira calls are not part of the REST/WS load surface)

## Decisions

### Scripts located under `test/load/` (not `k6/` at repo root)

- Rationale: keeps load-test code close to the existing `test/` directory structure used by Jest and Playwright; separates from application source
- Alternative considered: `k6/` at repo root — rejected to avoid a new top-level directory convention

### Rate limits raised via env vars, not code

- Rationale: limits are already read from `process.env` in `src/config/rate-limits.ts`; raising them for the test stack requires no code change and keeps production defaults intact
- Alternative considered: removing throttling entirely for the test stack — rejected because 429 behavior itself is worth observing

### 500 VUs by default, smaller runs labelled

- Rationale: Risk R7 states 500 concurrent users may not be reproducible on student laptops; the VU count is a parameter, so a laptop run states its lower number and ceiling honestly
- Alternative considered: forcing 500 VUs regardless — rejected because it would measure throttling/lock contention rather than raw API p95

### Bottlenecks documented and ticketed, not fixed

- Rationale: this change is planning-only for load-testing evidence; code fixes belong in separate changes/tickets
- Alternative considered: fixing the pessimistic board lock and eager loading inline — rejected as out of scope for this change

## Risks / Trade-offs

- [Rate limits still throttle if clients share one IP] → Raise the `RATE_LIMIT_*` values above the run rate and fail the run on any 429; document that distributed clients need separate IPs or higher limits
- [Pessimistic board lock serializes moves on one board] → Spread VUs across multiple boards in the mixed scenario; document lock contention as a bottleneck ticket
- [Eager relation loading slows board load under many cards] → Keep test boards small (default 3 columns, few cards); document N+1 as a bottleneck ticket
- [WebSocket handshake JWT verification loads the Node event loop] → Measure a smaller soak first; if the event loop lags, reduce concurrency or report the ceiling honestly
