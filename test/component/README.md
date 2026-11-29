# jira-sync component tests

Real `JiraGateway` over HTTP to `support/jira-stub.ts` (no `JIRA_GATEWAY` override). Only configuration is replaced: `OUTBOX_CONFIG`, `OUTBOX_CLOCK` and, in `http-errors`, `JIRA_GATEWAY_OPTIONS` (a short request timeout).

## Run

Needs PostgreSQL (see `test/setup-env.ts`).

```bash
pnpm test:component   # this folder
pnpm test:e2e         # all *.e2e-spec.ts
```

`OUTBOX_POLL_INTERVAL_SECONDS=0` disables polling; `OutboxWorker.drain()` runs the due rows. `latency` runs the real poller with a 30 s interval, so only the immediate `kick()` after a move can meet the 5 s budget.

## What is covered where

These suites test the wire: URLs, headers, token refresh, response parsing, pagination and how HTTP failures turn into retry or dead-letter decisions. The business rules behind each flow are asserted once, in `test/jira-*.e2e-spec.ts` (fake gateway), and are not repeated here: import mapping (`jira-import`), bad signature, duplicate delivery and loop guard (`jira-webhook`), notification payloads (`jira-conflicts`), unlinked cards (`jira-comment-sync`).

| Suite         | What it proves over HTTP                                                                                                                                                                                                                                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pipeline`    | token refresh then the call with the new token; move -> one transition + sync log; comment -> one comment POST; unlinked card makes no call                                                                                                                                                                                                   |
| `inbound`     | signed status webhook moves the card and enqueues nothing                                                                                                                                                                                                                                                                                     |
| `conflict`    | both orderings (local move first, Jira first): Jira wins, no transition, conflict row, notification, WARN log                                                                                                                                                                                                                                 |
| `outage-http` | stub `down`: 3 moves stay `PENDING`, every retry is scheduled within `OUTBOX_MAX_DELAY_MS` (at most 60 s), all arrive once and in order once it has passed                                                                                                                                                                                                                     |
| `http-errors` | 429 + `Retry-After` (gateway waits once, row rescheduled); 5xx on a read (retried in the attempt) and on the transition POST (not resent blindly); refresh rejected -> `requiresReconnect`; timeout -> `outcome: unknown`, no resend; 400 -> dead letter; outage past `OUTBOX_MAX_AGE_HOURS` -> dead letter listed by `GET /jira/sync/outbox` |
| `pagination`  | issue search follows the stub's page tokens: 55 issues in exactly 2 pages                                                                                                                                                                                                                                                                     |
| `latency`     | move and comment reach the stub in under 5 s (5 runs each, real timers)                                                                                                                                                                                                                                                                       |

Shared fixtures (statuses, transitions, `MutableClock`, webhook payload/signature helpers, `moveCard`) live in `support/fixtures.ts`.

## Stub modes

`new JiraStub({ baseUrl: '', cloudId })`, then `await stub.start()` (`stub.url`).

- `normal`: happy path.
- `down` (`setMode('down')`): the connection is destroyed.
- `status` (`setStatus(code, options)`): matching requests get `code` and are not processed.
- `delay` (`setDelay(ms, options)`): matching requests are answered after `ms`, then processed (so a client that timed out may still have its call applied).

`options` (both faulting modes): `times` limits the fault to the first N matching requests, `when({ method, path })` restricts it to some requests (default: all, token endpoint included), and for `status` also `headers` (for example `Retry-After`) and `body`.

Seed with `seedProject`/`seedIssue`/`seedTransitions`/`seedComments`; inspect `findCalls(predicate)`/`lastCall()` (`RecordedCall.receivedAt` is epoch ms); `reset()` clears all.

## Add a scenario

1. Add `test/component/jira-sync/<name>.e2e-spec.ts`; in `beforeAll` start the stub, point `JIRA_AUTH_BASE_URL`/`JIRA_API_BASE_URL` at `stub.url`, compile `AppModule`, `configureApp`, `init()`.
2. Create a board, save `JiraConnectionEntity`, set `BoardEntity.jiraProjectKey`, link cards, seed the stub issue/transitions; drive via `test/helpers.ts` and assert with `waitFor` + `stub.findCalls` (`worker.drain()` for non-move flows when poll=0). When the test injects `MutableClock`, call `clock.reset()` in `beforeEach`.
