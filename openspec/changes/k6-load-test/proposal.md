# Proposal

## Why

BoardSync has no load-testing evidence for its non-functional requirements. The project needs k6 scripts (login, load board, move card, mixed scenario) plus a load-test report documenting p95 API latency, WebSocket concurrency, bottlenecks, and the honest measured ceiling. Risk R7 already flags that 500 concurrent users may not be reproducible on student laptops, so the report must state hardware and the measured ceiling honestly (T-53).

## What Changes

- New k6 load-test scripts under `test/load/`: `login.js`, `load-board.js`, `move-card.js`, `mixed.js`, and a WebSocket concurrency script
- Rate-limit environment variables raised to 600 for the test stack (`RATE_LIMIT_LOGIN`, `RATE_LIMIT_PER_MINUTE`, `RATE_LIMIT_REGISTER`) — env-only, no code change
- New documentation `docs/testing/load-test.md`: test-machine specification, stack used, k6 commands, results, bottleneck findings, and ticket references
- Bottlenecks identified from code review (pessimistic board lock on card move, eager relation loading on board load) are documented and turned into KAN tickets, not fixed in code during this change

## Capabilities

### New Capabilities

- `load-testing`: Defines the load-testing non-functional requirements — k6 scripts, p95 API latency thresholds (p95 < 300 ms for typical API requests), WebSocket concurrency targets (starting at 200 VUs, ramping toward 500), ramp procedure, results reporting, and bottleneck handling policy

### Modified Capabilities

- None

## Impact

- New files: `test/load/*.js`, `docs/testing/load-test.md`
- No existing source code is modified
- Test stack requires rate-limit env vars raised (no code change)
- Affected systems: REST API (`/auth/login`, `/boards`, `/cards/:id/move`), WebSocket namespace `/realtime`, PostgreSQL
