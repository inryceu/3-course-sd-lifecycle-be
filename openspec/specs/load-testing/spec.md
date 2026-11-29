# load-testing Specification

## Purpose
Defines load-testing non-functional requirements for BoardSync's REST API and WebSocket layer: k6 scripts, p95 API latency thresholds, WebSocket concurrency targets, ramp procedure, results reporting, and bottleneck handling policy.

## Requirements

### Requirement: k6 scripts exist for core user journeys

The repository SHALL contain k6 scripts under `test/load/` for login, load board, move card, and a mixed scenario.

#### Scenario: Login script authenticates and reuses token

- **WHEN** `test/load/login.js` runs with a single VU
- **THEN** it performs `POST /auth/login`, extracts `accessToken`, and reuses it in subsequent iterations without re-authenticating

#### Scenario: Load-board script fetches board detail

- **WHEN** `test/load/load-board.js` runs with an authenticated VU
- **THEN** it calls `GET /boards` and `GET /boards/:boardId` and records response timings

#### Scenario: Move-card script updates card position

- **WHEN** `test/load/move-card.js` runs with an authenticated VU
- **THEN** it calls `PATCH /cards/:cardId/move` and records response timings

#### Scenario: Mixed scenario combines journeys

- **WHEN** `test/load/mixed.js` runs with multiple VUs
- **THEN** it weights login, board load, and card move iterations and reports aggregate p95 latency

### Requirement: p95 API latency threshold

Typical API requests SHALL have a p95 latency below 300 ms under the configured load.

#### Scenario: p95 measured on mixed scenario

- **WHEN** the mixed k6 scenario runs at the configured VU count
- **THEN** p95 for `GET /boards`, `GET /boards/:id`, and `PATCH /cards/:id/move` is reported and compared against 300 ms

### Requirement: WebSocket concurrency target

The system SHALL hold the configured number of concurrent WebSocket connections to `/realtime` for several minutes.

#### Scenario: 200 concurrent WebSocket connections held

- **WHEN** 200 VUs open Socket.IO connections to `/realtime` with valid JWT handshake and join a board room
- **THEN** all 200 connections remain open for several minutes without server-initiated disconnect

### Requirement: Rate limits raised for test stack

Rate-limit environment variables SHALL be set to 600 for the test stack to avoid throttling during load tests.

#### Scenario: Login rate limit is 600 per 5 minutes

- **WHEN** the test stack runs with `RATE_LIMIT_LOGIN=600`
- **THEN** 600 login attempts from a single client within 5 minutes are not rejected with 429

#### Scenario: Global rate limit is 600 per minute

- **WHEN** the test stack runs with `RATE_LIMIT_PER_MINUTE=600`
- **THEN** 600 requests per minute from a single client are not rejected with 429

### Requirement: Load-test results documented

Results and test-machine specification SHALL be documented in `docs/testing/load-test.md`.

#### Scenario: Report contains machine spec and results

- **WHEN** a load test run completes
- **THEN** `docs/testing/load-test.md` contains CPU, RAM, OS, client count, stack used, k6 commands, measured p95 per endpoint, WebSocket concurrency ceiling, and bottleneck findings

### Requirement: Bottlenecks fixed or turned into tickets

Bottlenecks found during load testing (indexes, N+1 queries) SHALL either be fixed or recorded as KAN tickets.

#### Scenario: Bottleneck outcome recorded

- **WHEN** a bottleneck is identified during load testing
- **THEN** it is either fixed in code or documented as a KAN ticket reference in `docs/testing/load-test.md`

### Requirement: Load starts at 200 VUs

Load tests SHALL start at 200 virtual users rather than 500, with the measured ceiling reported honestly.

#### Scenario: Ramp begins at 200 VUs

- **WHEN** the mixed k6 scenario runs
- **THEN** it ramps to 200 VUs initially, with results and any observed ceiling documented in `docs/testing/load-test.md`
