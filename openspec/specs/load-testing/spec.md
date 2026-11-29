# load-testing Specification

## Purpose
Defines load-testing non-functional requirements for BoardSync's REST API and WebSocket layer: k6 scripts, p95 API latency thresholds, WebSocket concurrency targets, ramp procedure, results reporting, and bottleneck handling policy.

## Requirements

### Requirement: k6 scripts exist for core user journeys

The repository SHALL contain k6 scripts under `test/load/` for login, load board, move card, and a mixed scenario.

#### Scenario: Scripts seed their own accounts

- **WHEN** any script under `test/load/` starts
- **THEN** `setup()` registers a configurable number of users, each with its own board, columns and cards, and the VUs reuse those tokens, so only the login journey exercises `POST /auth/login`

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

The system SHALL hold the configured number of concurrent WebSocket connections (default 500) to the `/realtime` Socket.IO namespace for several minutes.

#### Scenario: Configured number of WebSocket connections held

- **WHEN** the soak script opens that many connections (engine.io transport at `/socket.io/`, namespace `/realtime`, JWT in the connect packet) and each joins a board room it can access
- **THEN** every connection is acknowledged, answers the heartbeat, stays open for the hold time without a server-initiated disconnect, and receives the board events produced during the run

#### Scenario: An empty or failed run fails the soak

- **WHEN** no connection succeeds, a connection closes unexpectedly, or no heartbeat or room event is seen
- **THEN** the script exits non-zero (count-based thresholds, never a Rate threshold alone)

### Requirement: Rate limits raised for test stack

Rate-limit environment variables SHALL be raised on the test stack above the request rate of each rate-limit client in the run (values documented in `docs/testing/load-test.md`). By default every k6 VU shares one client; with `SPREAD_CLIENTS=1` each VU is its own client, which applies only when k6 reaches the backend directly. Production defaults stay untouched.

#### Scenario: A throttled response fails the run

- **WHEN** any request of a k6 run receives 429
- **THEN** the `rate_limited` counter is non-zero and the run exits non-zero, so the rate limiter is never mistaken for application capacity

#### Scenario: One rate-limit client per VU

- **WHEN** a REST script runs with `SPREAD_CLIENTS=1` against the backend with `TRUST_PROXY=1`
- **THEN** every request of a VU carries an `X-Forwarded-For` address derived from the VU number, so the rate limiter counts each VU as a separate client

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

### Requirement: Ramp to 500 VUs, smaller runs labelled

The scripts SHALL ramp to `VUS` virtual users (default 500) over `RAMP`, hold for `HOLD` and ramp down. A run with fewer VUs (smoke or laptop-limited) SHALL be documented as such with its measured ceiling.

#### Scenario: Default run ramps to 500 VUs

- **WHEN** a script runs without `VUS`
- **THEN** it ramps to 500 VUs with think time between requests

#### Scenario: Thresholds separate typical requests from login

- **WHEN** a REST script finishes
- **THEN** `p(95)<300` is evaluated on the requests tagged `kind:typical` only, login has its own threshold, and failed checks or a failed-request rate above 1 % fail the run
