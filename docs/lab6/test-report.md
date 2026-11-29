# Lab 6: test report (T-61 / KAN-72)

The written result of Lab 6 for BoardSync: what was tested, with which tools and where, the results with coverage, the defects found and what was done about them, the NFR measurements, and whether the system meets its requirements.

State reported: backend `main` `a96edf4` and frontend `main` `6b8faec` (29 Nov 2026; `dev` has the same trees). Inputs still in review at the time of writing are named with their pull requests; their numbers are quoted from the branches:

| Input | Ticket | Pull requests |
|---|---|---|
| FR/NFR validation and README traceability table | KAN-68 (T-57) | frontend [#77](https://github.com/inryceu/3-course-sd-lifecycle-fe/pull/77) / [#78](https://github.com/inryceu/3-course-sd-lifecycle-fe/pull/78) |
| Jira-sync defect fixes, defect log section JS-1..JS-11 | KAN-69 (T-58) | backend [#116](https://github.com/inryceu/3-course-sd-lifecycle-be/pull/116) / [#117](https://github.com/inryceu/3-course-sd-lifecycle-be/pull/117), frontend [#81](https://github.com/inryceu/3-course-sd-lifecycle-fe/pull/81) / [#82](https://github.com/inryceu/3-course-sd-lifecycle-fe/pull/82) |
| Demo environment, restore drill, defect log OPS-1/OPS-2, v1.0.0 | KAN-71 (T-60) | backend [#114](https://github.com/inryceu/3-course-sd-lifecycle-be/pull/114) / [#115](https://github.com/inryceu/3-course-sd-lifecycle-be/pull/115), frontend [#79](https://github.com/inryceu/3-course-sd-lifecycle-fe/pull/79) / [#80](https://github.com/inryceu/3-course-sd-lifecycle-fe/pull/80) |
| Recommendations (uses this report) | KAN-73 (T-62) | backend [#112](https://github.com/inryceu/3-course-sd-lifecycle-be/pull/112) / [#113](https://github.com/inryceu/3-course-sd-lifecycle-be/pull/113) |

## 1. Scope, tools and environment

### 1.1 Scope

| In scope | Out of scope |
|---|---|
| Backend REST API `/api/v1` (auth, boards, columns, cards, labels, comments, members, notifications, Jira OAuth/import/status/webhook/comment sync, conflicts, outbox, sync logs, health) | Real Jira Cloud writes: Jira is faked in every automated test (stub gateway over HTTP, signed webhook payloads). The [manual sandbox checklist](../testing/jira-sandbox-manual-checklist.md) is written but not executed (defect JS-3) |
| Realtime Socket.IO namespace `/realtime` | A month-long availability observation (NFR-REL-1) |
| Frontend SPA (React 18): auth, boards, cards, members, Jira sync screens, realtime hooks | Previous browser releases (NFR-COMP-1, accepted deviation) |
| Full stack in Docker Compose (nginx + backend + PostgreSQL + backup) | Production hardware: all measurements come from one laptop |
| Non-functional: latency, load, page load, sync time, security settings, backup and restore | |

### 1.2 Test levels and tools

| Level | What | Tool | Where it runs |
|---|---|---|---|
| Unit (backend) | services, guards, gateways, outbox, config | Jest 29 + ts-jest, coverage gates (`scripts/check-service-coverage.mjs`) | CI job **Tests** (`pnpm test:cov`) |
| Unit / component (frontend) | components, hooks, API client, contexts | Vitest 3 + Testing Library + MSW, gates (`scripts/check-module-coverage.mjs`) | CI job **Tests** (`pnpm test:coverage`) |
| API / integration (backend e2e) | every endpoint against a real PostgreSQL, every response validated against `docs/api/openapi.yaml` (jest-openapi) | Jest + supertest | CI job **Tests** (`pnpm test:e2e`) |
| Component (backend, Jira sync) | real `JiraGateway` over HTTP to a Jira stub; retries, 429/5xx/timeouts, pagination, latency | Jest + HTTP stub (`test/component/jira-sync/`) | CI job **Tests** (part of `pnpm test:e2e`) |
| System (backend) | end-to-end Jira journeys with timings (import, outbound, inbound) | Jest (`test/system/`), writes `latency-jira-sync.json` | CI job **Tests** |
| API black-box | 43 requests, 112 assertions over the running app | Postman collection + Newman (`test/postman/`) | workflow **API tests (Newman)** |
| System (UI) | register/login, board and drag, Viewer limits, realtime moves and comments, 100-card load time, 1280 px layout | Playwright: Chromium, Firefox, Edge | workflow **System tests (Playwright)** against `docker-compose.full.yml` |
| Load | REST mix and WebSocket soak | k6 v2.4.0 (`test/load/`) | by hand, section 4.2 |
| Security / ops checks | JWT lifetime, bcrypt cost, token encryption, TLS, backup/restore | curl, psql, OpenSSL, runbook scripts | by hand, records linked in section 4 |

### 1.3 Environments

| Environment | Description |
|---|---|
| CI | GitHub Actions `ubuntu-latest` (2 vCPU), Node 22 (`.nvmrc`), PostgreSQL 16 service container for e2e; Playwright starts the full Compose stack with raised `RATE_LIMIT_*` |
| Local full stack | Windows 11, Intel Core i5-13500H (12 cores / 16 threads), 16 GB RAM, Docker Desktop (16 CPUs, 12.7 GB); `boardsync-full` built from `dev` `1d3dc68` (nginx on `http://localhost:8090`, backend Node 22.23, PostgreSQL 16, backup service), `BCRYPT_ROUNDS=10`, rate limits raised to 10 000/min, login and register 1 000 per 5 min |
| Demo stack | `boardsync-demo` (KAN-71, `docker-compose.demo.yml`): seeded data, used for the demo rehearsal and the restore drill |
| Production profile | `docker-compose.prod.yml` (TLS nginx); used for the TLS record of 24 Nov |

Test data: every automated test and every manual check creates its own users (`<ticket>-<timestamp>@example.com`, `k6-<ts>-<n>@example.com`). The "Demo board", which is linked to the team's real Jira project, was never touched.

## 2. Results of unit, component and system tests

### 2.1 CI runs on `main` (all green)

| Repository | Workflow / job | Result | Run |
|---|---|---|---|
| backend `a96edf4` | CI Pipeline: Lint, TypeCheck, **Tests**, Build, Docker Build, Dependency Audit | success | [run 46268549803](https://github.com/inryceu/3-course-sd-lifecycle-be/actions/runs/46268549803), Tests job [141363986380](https://github.com/inryceu/3-course-sd-lifecycle-be/actions/runs/46268549803/job/141363986380) |
| backend `a96edf4` | API tests (Newman) | success | [run 46268549758](https://github.com/inryceu/3-course-sd-lifecycle-be/actions/runs/46268549758) |
| frontend `6b8faec` | CI Pipeline: Lint, TypeCheck, **Tests**, Build, Docker Build, Dependency Audit | success | [run 46268562414](https://github.com/inryceu/3-course-sd-lifecycle-fe/actions/runs/46268562414), Tests job [141364027383](https://github.com/inryceu/3-course-sd-lifecycle-fe/actions/runs/46268562414/job/141364027383) |
| frontend `6b8faec` | System tests (Playwright), Chromium + Firefox + Edge | success | [run 46268562417](https://github.com/inryceu/3-course-sd-lifecycle-fe/actions/runs/46268562417) |

Coverage reports are uploaded as the `coverage` artifact of each Tests job; the system-test timings as `latency-jira-sync` (backend) and `playwright-report` (frontend).

### 2.2 Unit tests and coverage

Numbers from the CI runs above, reproduced locally on 29 Nov on clean `main` checkouts (`pnpm test:cov` in the backend, `pnpm test:coverage`, i.e. `vitest run --coverage` plus the module gate, in the frontend); local and CI figures are identical.

| | Backend (Jest) | Frontend (Vitest) |
|---|---|---|
| Suites / files | 60 passed of 60 | 22 passed of 22 |
| Tests | **781 passed**, 0 failed | **192 passed**, 0 failed |
| Lines | **81.34 %** (3144/3865) | **78.46 %** (2591/3302) |
| Statements | 81.38 % | 78.46 % |
| Branches | 70.09 % | 90.98 % |
| Functions | 71.78 % | 75.39 % |
| Global gate (lines) | 75 %: met | 75 %: met |
| Module gates | auth and jira-sync application services at least 85 % each: 16 files, all met (lowest `jira-import.service.ts` 90.56 %); boards services at least 80 % each: all met (lowest `boards-facade.service.ts` 85.71 %); boards module at least 90 %: 91.87 % | `features/boards` 98.88 % lines / 97.55 % branches (gate 95 / 90); `features/cards` 96.66 % / 92.23 % (gate 95 / 85) |

After KAN-69 (branch, CI green on PRs #116/#117): backend 793 unit tests, lines 81.49 %.

### 2.3 Backend API, component and system tests (e2e job)

`pnpm test:e2e` in the CI Tests job: **29 suites, 215 tests, all passed** (KAN-69 branch: 219). Every supertest response, error bodies included, is validated against `docs/api/openapi.yaml`.

| Group | Folder | Suites | What they prove |
|---|---|---|---|
| API / integration | `test/*.e2e-spec.ts` | 19 | auth, boards, members, labels and comments, notifications, health, migrations, security (headers, 6th registration and 11th login get 429), realtime, Jira OAuth, import, status sync, webhook, comment sync, conflicts, outbox, outbox outage, sync logs |
| Component (Jira sync over HTTP) | [`test/component/jira-sync/`](../../test/component/README.md) | 7 | `pipeline`, `inbound`, `conflict`, `outage-http`, `http-errors` (429 + Retry-After, 5xx, refresh rejected, timeout, dead letter), `pagination` (55 issues in 2 pages), `latency` |
| System (Jira journeys with timings) | `test/system/` | 3 | import of 55 issues, move to Jira stub, webhook to DB and to socket; results in [jira-sync-latency-report.md](../testing/jira-sync-latency-report.md) |

### 2.4 API black-box tests (Newman)

[Run 46268549758](https://github.com/inryceu/3-course-sd-lifecycle-be/actions/runs/46268549758): 1 iteration, **43 requests, 112 assertions, 0 failed**; average response 13 ms (min 2, max 85 ms) on the CI runner. Collection: [`test/postman/boardsync.postman_collection.json`](../../test/postman/boardsync.postman_collection.json).

### 2.5 System tests in the browser (Playwright, 3 browsers)

[Run 46268562417](https://github.com/inryceu/3-course-sd-lifecycle-fe/actions/runs/46268562417): **25 passed in 19.8 s** = 1 setup + 8 tests in each of Chromium, Firefox and Edge; no retries, no flaky tests.

| Test | Chromium | Firefox | Edge |
|---|---|---|---|
| register, log out and sign in again | pass | pass | pass |
| create a board, add cards, drag a card to another column | pass | pass | pass |
| board with 100 cards loads in under 2 s (NFR-PERF-1) | pass | pass | pass |
| no horizontal overflow at 1280 px (NFR-UI-1) | pass | pass | pass |
| card moved by another user appears without reload | pass | pass | pass |
| propagation of a move, measured (T-52) | pass | pass | pass |
| propagation of a comment, measured (T-52) | pass | pass | pass |
| a Viewer sees the board but cannot change it | pass | pass | pass |

### 2.6 Totals

| Level | Tests | Failed |
|---|---|---|
| Backend unit | 781 | 0 |
| Frontend unit / component | 192 | 0 |
| Backend API + component + system (e2e) | 215 | 0 |
| Newman | 43 requests / 112 assertions | 0 |
| Playwright | 25 (8 x 3 browsers + setup) | 0 |

## 3. Defects found

Source of truth: the frontend [defect log](https://github.com/inryceu/3-course-sd-lifecycle-fe/blob/main/docs/testing/defect-log.md) (KAN-70), extended by KAN-71 (OPS-1, OPS-2, TC-4 closed; [branch](https://github.com/inryceu/3-course-sd-lifecycle-fe/blob/main/docs/testing/defect-log.md)) and KAN-69 (JS-1..JS-11; [branch](https://github.com/inryceu/3-course-sd-lifecycle-fe/blob/main/docs/testing/defect-log.md)). This report adds two findings from the load run (LT-1, LT-2). Severity scale: Highest (feature or service does not work), High (wrong or unsafe behaviour on a main path), Medium (degraded behaviour, accessibility, AC detail), Low (cosmetic, test-only gap).

### 3.1 Summary

| Source | Highest | High | Medium | Low | Fixed | Open (fix later) | Accepted / deferred | Closed, no defect |
|---|---|---|---|---|---|---|---|---|
| Test campaigns + review findings + ops (TC, RV, OPS; KAN-70/71) | 2 | 5 | 21 | 10 | 37 | 0 | 1 (DF-1) | 2 (TC-3, TC-9, not counted) |
| Jira sync (JS; KAN-69) | 0 | 1 | 3 | 7 | 2 (+1 closed earlier) | 4 | 4 | 0 |
| Load run (LT; this report) | 0 | 0 | 1 | 1 | 0 | 1 | 1 | 0 |
| **Total (51)** | **2** | **6** | **25** | **18** | **39 (+1 closed earlier)** | **5** | **6** | **2** |

No Highest or High defect is open: the two Highest (RV-1, RV-22) and five High defects from the campaigns are fixed and merged; the one High Jira-sync defect (JS-1) is fixed on the KAN-69 branch.

### 3.2 Highest and High defects

| ID | Severity | Area | Defect | Impact | Fix / decision |
|---|---|---|---|---|---|
| RV-1 | Highest | BE bootstrap | Sanitizing logger recursed forever once installed | the backend crashed on its first log line | fixed `7468406` (KAN-47), merged |
| RV-22 | Highest | FE Jira sync | conflict resolve sent `JIRA`/`BOARD` instead of `jira`/`boardsync` | every conflict resolve was rejected | fixed `57d4cb0` (KAN-48), merged |
| RV-2 | High | BE auth | `@Throttle` named non-existent throttlers | login/register limits never applied (brute force) | fixed `7468406`, merged; covered by `security.e2e-spec` |
| RV-3 | High | BE config | webhook URL and `manage:jira-webhook` scope removed from env files | inbound Jira sync could not be registered | reverted `d225958` |
| RV-8 | High | FE realtime | client stopped reconnecting while the indicator looked healthy | silent loss of live updates | fixed `f6bd835` (KAN-39), merged; KAN-62 hook tests |
| RV-14 | High | FE cards | failed saves and comments were silent and could discard input | data loss for the user | fixed `23650f4` (KAN-42), merged |
| RV-23 | High | FE Jira sync | resolved conflicts listed with live buttons, list not paged | wrong actions offered | fixed `57d4cb0`, merged |
| JS-1 | High | BE comment sync | comment mirroring called Jira fire-and-forget; an outage or crash lost the mirror | breaks NFR-REL-2 for comments | fixed on KAN-69: `ADD_COMMENT` through the durable outbox, retried 24 h, duplicate check on retry, dead-letter notification; 8 tests failed before the fix |

### 3.3 Medium and Low defects (by group)

| Group | IDs | Fix / decision |
|---|---|---|
| Test campaigns (auth tests, contract tests, performance e2e) | TC-1, TC-2, TC-4..TC-8 | all fixed (KAN-56, KAN-57, KAN-65); TC-4: every e2e response validated against OpenAPI |
| Security hardening review | RV-4..RV-7 | fixed (log redaction, per-client rate buckets with `TRUST_PROXY`, default CSP, spec aligned) |
| Realtime, card panel, deadlines, conflicts UI | RV-9..RV-13, RV-15..RV-21, RV-24..RV-28 | fixed (a11y, paging, permissions, drafts, deadline format, status texts) |
| Ops (KAN-71) | OPS-1 Medium (fixed Compose names blocked a second stack), OPS-2 Low (raw `jira.sync.failed` text) | fixed on KAN-71 (`docker-compose.demo.yml`; readable notification, test failed before) |
| Jira sync (KAN-69) | JS-2 Medium (Retry-After not passed to the outbox) | fixed on KAN-69 |
| | JS-4 Medium (no user notice of failed syncs) | closed by KAN-46 and JS-1 |
| | JS-3 Medium (sandbox checklist never run), JS-5 Low (unknown cursor gives 200), JS-6 Low (logs without mapping not listed), JS-11 Low (Jira-to-UI journey proven in two halves) | fix later; JS-3 and JS-11 together with one run against a disposable Jira project (owner Pavlo) |
| | JS-7..JS-10 Low (superseded rows stored as `SENT`, dead legacy path, text-based duplicate check, per-card order blocks comments behind a dead move) | accepted, reasons in the defect log |
| Frontend polish | DF-1 Low (mobile padding on resize) | deferred to a UI polish ticket |

### 3.4 Findings of the load run (new)

| ID | Severity | Area | Finding | Impact | Decision |
|---|---|---|---|---|---|
| LT-1 | Medium | BE performance | At 500 concurrent VUs typical p95 is 465 ms (clean run) against the 300 ms target; at 250 VUs it is 50 ms. No request failed. Backend container CPU peaked at 286-311 %; in the repeat run card move was the slowest endpoint, then board detail. Likely causes (single Node process, board-row lock on moves, unbounded board-detail query) are hypotheses from reading the code, not profiled. | NFR-PERF-2 not met at the 500-user target on the test laptop; responses slow down but nothing is lost | Fix later: profile move and board detail per endpoint to confirm the cause, then scale out (second backend instance needs the Redis adapter, recommendations W1/W5/W10 in [recommendations.md](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/docs/lab6/recommendations.md)); repeat the run on a dedicated server. PM to raise the ticket. |
| LT-2 | Low | Ops / security | In `docker-compose.full.yml` the backend port is published on `127.0.0.1` with `TRUST_PROXY=1`, so a process on the host that calls it directly can choose its rate-limit key with `X-Forwarded-For` (this is what `SPREAD_CLIENTS` uses). Through the web nginx of that stack the key cannot be spoofed (checked: it appends its peer address and the backend takes the last entry). | local only; the production profile publishes no backend port and its nginx overwrites `X-Forwarded-For` with the peer address (`nginx/snippets/proxy.conf`) | Accepted: needed for local debugging; do not publish the backend port in any internet-facing setup. |

## 4. NFR measurements and conformance

### 4.1 Summary

| NFR | Target | Measured | Where | Conformance |
|---|---|---|---|---|
| NFR-PERF-1 page load | board with 100 cards in at most 2 s | 381-451 ms in Chromium, Firefox, Edge (KAN-54 run); 210-417 ms in 5 Chromium runs; CI passes the 2000 ms budget in all three browsers with `retries: 0` | `e2e/performance.spec.ts`, frontend README "Performance and compatibility" | **Met** |
| NFR-PERF-2 API latency | typical request p95 at most 300 ms | smoke 10 VUs: 31 ms; **250 VUs: 50 ms; 500 VUs: 465 ms** (repeat run, host shared with other activity: 2.38 s); Newman on CI: average 13 ms | section 4.2 | **Met up to 250 concurrent users, not met at 500** on the test laptop (LT-1); REST latency measured without the nginx hop |
| NFR-PERF-3 sync time | Board and Jira propagation at most 5 s | board to Jira stub: median 186 ms, max 218 ms; Jira webhook to DB: median 90 ms, max 103 ms; webhook to socket: median 61 ms, max 79 ms; move seen in another browser: 87 ms (Chromium), 297 ms (Firefox); demo rehearsal 53 ms | [latency report](../testing/jira-sync-latency-report.md), component test `latency`; demo rehearsal: [demo runbook](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/docs/runbooks/demo.md) | **Met against the stub**; real Jira latency not measured (JS-3) |
| NFR-SCA-1 load | up to 500 concurrent users | **500 VUs** for 3 min: 77 871 requests, 0 failed, 0 rate-limited, 100 % checks; **500 WebSocket connections held 5 min**: 100 % connected and joined, 0 unexpected closes, 5 501 heartbeats answered, 3 836 room events delivered | section 4.2 | **Partial**: capacity and correctness held (no errors, no dropped sockets), but the latency target is missed at that load (NFR-PERF-2), and REST and sockets were run separately, not together |
| NFR-REL-1 availability | 99.5 % per month | `/health/ready` polled every 3 s for 10 min: 187/187 OK | FR/NFR validation (KAN-68) section 4 | Partial: no month observed, no monitoring |
| NFR-REL-2 Jira outage | changes queued, resynced within 1 min | 100 moves queued through a 5 min outage, drained within 60 s; comments through the outbox since KAN-69 | `jira-outbox-outage.e2e-spec.ts`, component `outage-http` | Met for status moves; met for comments once KAN-69 is merged |
| NFR-SEC-1..4 | JWT at most 1 h, tokens AES-256-GCM, TLS 1.2+, bcrypt cost at least 10 | `exp - iat = 3600`; 19 cipher unit tests; TLS 1.0/1.1 refused, 1.2/1.3 accepted; hash `$2b$10$` | FR/NFR validation section 3, [tls-verification.md](../tls-verification.md) | Met (TLS on the 24 Nov record, self-signed) |
| NFR-MNT-1 backup | daily automated backup | backup 0.8 s; restore drill back in service in 31 s, all rows restored | [db-restore runbook drill log](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/docs/runbooks/db-restore.md) (KAN-71) | Met (configured and drilled; no 03:00 cycle observed) |
| NFR-UI-1 / NFR-COMP-1 | from 1280 px; latest two versions of Chrome, Firefox, Edge | no overflow at 1280 x 720; current stable of all three browsers in CI | Playwright | UI-1 met; COMP-1 partial (previous release not run, accepted deviation) |

The status of each requirement with its evidence is kept in the [FR/NFR validation](https://github.com/inryceu/3-course-sd-lifecycle-fe/blob/main/docs/testing/fr-nfr-validation.md) and the frontend README traceability table (KAN-68); the NFR-PERF-2 and NFR-SCA-1 rows there are updated with the numbers below.

### 4.2 Load test (full run, 29 Nov)

Scripts, thresholds and every run in detail: [load-test.md](../testing/load-test.md). k6 ran in a container on the stack's Docker network; the default profile of the scripts (ramp 1 min to 500 VUs, hold 3 min, 15 s down; 20 seeded accounts with 10 cards each; 1-3 s think time; mix 10 % login, 60 % load board, 30 % move card).

The REST runs went straight to the backend with `SPREAD_CLIENTS=1` (each VU its own rate-limit client, as 500 real browsers would be). Through nginx all VUs share one client key, and at about 300 requests/s and 25 logins/s even the raised limits of the team stack would answer 429 within a minute, which would measure the limiter, not the application. The price is that these REST latencies leave out the nginx hop. The WebSocket soak, which makes few HTTP requests, went through nginx.

| Run | Load | Requests | typical p50 / p95 | login p95 | Failed / 429 | Backend peak CPU |
|---|---|---|---|---|---|---|
| `mixed.js` | 500 VUs, 3 min hold | 77 871 (297/s) | 126 ms / **465 ms** | 242 ms | 0 / 0 | 286 % |
| `mixed.js` | 250 VUs, 3 min hold | 40 456 (174/s) | 10 ms / **50 ms** | 105 ms | 0 / 0 | n/a |
| `mixed.js` + per-endpoint p95 (host shared with another test run) | 500 VUs, 3 min hold | 61 424 (235/s) | 300 ms / 2.38 s; move p95 4.37 s, board detail 3.12 s, list 2.12 s | 1.20 s | 0 / 0 | 311 % |
| `websockets.js` | 500 sockets, 1 min ramp, 5 min hold | 478 HTTP (mover p95 66 ms) | connect p95 11 ms | n/a | 0 / 0, 0 unexpected closes | 50 % |

Conclusions:

- The system holds 500 concurrent users and 500 open sockets without an error, a 429 or a dropped connection: capacity and correctness hold. NFR-SCA-1 is nevertheless only **Partial**: at 500 VUs the system is saturated (p95 above the target, 465 ms to 2.38 s in two runs), and the REST mix and the socket soak were two separate runs, so 500 users that browse and hold a socket at once were not measured.
- Latency stays far inside the target up to 250 users (p95 50 ms) and exceeds it at 500 (p95 465 ms at best): NFR-PERF-2 holds to about half the target load on this laptop. The stack and the load generator share one machine, so a dedicated server would do better, but that has not been measured.
- Backend CPU is the highest of all containers, so the single Node process is the likely limit; card move (possibly the board-row lock, 25 VUs per board) and board detail (one unbounded graph query) were the slowest endpoints in the repeat run. These causes are hypotheses until profiled. Next steps are listed with LT-1.
- REST latencies exclude the nginx hop (the spread runs go straight to the backend), so a run through nginx would add its small proxy overhead.

## 5. Links to the test repositories and folders

| What | Backend [`inryceu/3-course-sd-lifecycle-be`](https://github.com/inryceu/3-course-sd-lifecycle-be) | Frontend [`inryceu/3-course-sd-lifecycle-fe`](https://github.com/inryceu/3-course-sd-lifecycle-fe) |
|---|---|---|
| Unit tests | next to the code: [`src/**/*.spec.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/tree/main/src) | next to the code: [`src/**/*.test.ts(x)`](https://github.com/inryceu/3-course-sd-lifecycle-fe/tree/main/src) |
| API / integration | [`test/*.e2e-spec.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/tree/main/test), OpenAPI validation [`test/openapi-setup.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/test/openapi-setup.ts) | API mocks (MSW) in the unit tests |
| Component | [`test/component/jira-sync/`](https://github.com/inryceu/3-course-sd-lifecycle-be/tree/main/test/component/jira-sync) | n/a |
| System | [`test/system/`](https://github.com/inryceu/3-course-sd-lifecycle-be/tree/main/test/system) | Playwright [`e2e/`](https://github.com/inryceu/3-course-sd-lifecycle-fe/tree/main/e2e), [`playwright.config.ts`](https://github.com/inryceu/3-course-sd-lifecycle-fe/blob/main/playwright.config.ts) |
| API black-box | [`test/postman/`](https://github.com/inryceu/3-course-sd-lifecycle-be/tree/main/test/postman) | n/a |
| Load | [`test/load/`](https://github.com/inryceu/3-course-sd-lifecycle-be/tree/main/test/load), [load-test.md](../testing/load-test.md) | n/a |
| Coverage gates | [`scripts/check-service-coverage.mjs`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/scripts/check-service-coverage.mjs), [`jest.config.js`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/jest.config.js) | [`scripts/check-module-coverage.mjs`](https://github.com/inryceu/3-course-sd-lifecycle-fe/blob/main/scripts/check-module-coverage.mjs), [`vitest.config.ts`](https://github.com/inryceu/3-course-sd-lifecycle-fe/blob/main/vitest.config.ts) |
| CI workflows | [`.github/workflows/ci.yml`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/.github/workflows/ci.yml), [`api-tests.yml`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/.github/workflows/api-tests.yml) | [`.github/workflows/`](https://github.com/inryceu/3-course-sd-lifecycle-fe/tree/main/.github/workflows) (`ci.yml`, `e2e.yml`) |
| Test documents | [`docs/testing/`](../testing/) (load test, Jira latency, sandbox checklist), [`docs/verification/`](../verification/) (KAN-24, 25, 34, 54 checklists), [tls-verification.md](../tls-verification.md), [db-restore runbook](../runbooks/db-restore.md) | [`docs/testing/`](https://github.com/inryceu/3-course-sd-lifecycle-fe/tree/main/docs/testing) (defect log; FR/NFR validation on KAN-68), README "FR/NFR Compliance" |

## 6. Limits of this report

- Jira was never called for real; every Jira figure comes from a stub (JS-3, JS-11 are the open items).
- All measurements were made on one laptop with the stack and the load generator together; they are a lower bound, not production capacity. The second 500-VU run shared the host with other, unmeasured, activity and is reported only for its per-endpoint ordering.
- Availability (NFR-REL-1) was observed for 10 minutes, not a month.
- Links to files that are still in review (KAN-68, KAN-69, KAN-71, KAN-73) are `main` links: they resolve once those pull requests are merged, which happens in the same release as this report.
