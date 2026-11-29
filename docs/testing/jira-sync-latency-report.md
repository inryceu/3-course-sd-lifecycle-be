# Jira sync: latency report (T-50, NFR-PERF-3)

**Requirement:** NFR-PERF-3, propagation Jira <-> BoardSync takes at most 5 s (absolute maximum, not a percentile).
**Environment:** Jira stub (`test/component/jira-sync/support/jira-stub.ts`), real HTTP gateway, real PostgreSQL. One local run on a developer machine, 2026-11-29. The same figures are produced by every CI run and uploaded as the `latency-jira-sync` artifact; quote that artifact for a CI number.
**Source:** `test-results/latency-jira-sync.json`, written by `test/system/support/latency.ts` (raw samples plus count, min, median, avg, max per label). The file is removed at the start of every Jest run, so it only ever holds one run.

## Backend journeys (Jest system tests, 5 samples each)

| Journey | Label | Samples | Min, ms | Median, ms | Max, ms | Budget, ms | Result |
|---|---|---|---|---|---|---|---|
| Import 55 issues (FR-05) | `jira-import` | 5 | 966 | 1090 | 1205 | none (informational) | n/a |
| Move card -> stub receives transition (FR-06) | `move->stub` | 5 | 128 | 186 | 218 | 5000 | pass |
| Webhook -> card moved in DB (FR-07) | `webhook->db` | 5 | 79 | 90 | 103 | 5000 | pass |
| Webhook -> realtime event on socket (FR-07) | `webhook->socket` | 5 | 55 | 61 | 79 | 5000 | pass |

`move->stub` is measured with the real outbox worker running and no `drain()`: the move commits, `JiraStatusSyncListener` calls `worker.kick()`, the worker sends the transition, and the stub records the arrival time. The worker's poll interval is set to 30 s in that suite, so a delivery within the 5 s budget can only come from the kick. The test fails when the listener does not wake the worker.

## Frontend journey (Playwright, full stack, one value per browser project)

| Journey | Label | Browser | Value, ms | Budget, ms | Result |
|---|---|---|---|---|---|
| Card moved by another user appears in the target column without reload | `move->ui` | chromium | 87 | 5000 | pass |
| same | `move->ui` | firefox | 297 | 5000 | pass |

These are the last of three repeats of one local run; earlier repeats on firefox were 0.3 to 1 s. Each project writes its own `latency-realtime-ui-<project>.json`.

## How the acceptance criterion is covered

The Jira stub exists only inside Jest and cannot deliver webhooks, so the full chain was split:

- Jira webhook -> DB -> realtime event: proven in the backend system tests (`jira-inbound`), with latency.
- Realtime event -> UI: proven in the frontend Playwright journey `e2e/realtime-move.spec.ts` against the full-stack compose.
- A full stack with a stub container was not built; it can be a separate task.

## Caveats

- The stub answers instantly; real Jira network latency is not included. The manual sandbox checklist is where real figures go, and it has not been run yet (see that document).
- Five samples per journey are a smoke-level proof against the 5 s maximum, not a statistical benchmark.

## How to reproduce

1. Start PostgreSQL (see README) and set the `DATABASE_*` variables for it.
2. `pnpm test:e2e test/system`
3. Read `test-results/latency-jira-sync.json`.
4. Frontend: start the full stack (`docker-compose.full.yml`), then in the fe repo `pnpm exec playwright test e2e/realtime-move.spec.ts --project=chromium --project=firefox`.
