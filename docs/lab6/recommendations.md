# Lab 6: recommendations for extension and optimisation (T-62 / KAN-73)

State assessed: backend `main` after Sprint 8 (identical to `dev`). Every claim below was checked against the code at that commit; links point to `main`. Effort scale: **S** up to 2 person-days, **M** up to 1 week, **L** more than 1 week. Estimates are for one developer who knows the module and include tests and OpenSpec work.

One correction first: [`docs/architecture/module-structure.md`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/docs/architecture/module-structure.md) links to an `ARCHITECTURE.md` that is not in this repository (it lives in the course documentation, next to the requirements specification). Section 4 quotes it from there. Add a copy under `docs/architecture/` so the link resolves.

## 1. Weak spots and proposed solutions

What is already sound and should not be redone: the Jira status write path is a durable outbox with `FOR UPDATE ... SKIP LOCKED` claiming ([`outbox.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/common/outbox/outbox.service.ts)), so several workers are safe; the deadline reminder claims rows with one `UPDATE ... WHERE reminder_sent_at IS NULL` ([`deadline-reminders.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/boards/application/deadline-reminders.service.ts)), so it is also safe with several instances; comments, notifications, sync logs, conflicts and the outbox list are cursor-paginated (cards by column and board detail are not, see W10).

| # | Weak spot (verified) | Evidence | Impact | Proposed solution | Effort |
| --- | --- | --- | --- | --- | --- |
| W1 | **Realtime works on one instance only.** Socket.IO rooms live in process memory, the plain `IoAdapter` is used (no Redis adapter), and domain events travel over the in-process `EventEmitter`. A second backend replica would deliver an event only to the sockets connected to the instance that handled the request. | [`realtime-io.adapter.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/realtime/presentation/realtime-io.adapter.ts), [`realtime.gateway.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/realtime/presentation/realtime.gateway.ts), [`event-emitter.publisher.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/common/events/event-emitter.publisher.ts) | Horizontal scaling (NFR-SCA-1) is blocked for live updates; the REST API and the outbox are not. | Add `@socket.io/redis-adapter` in `RealtimeIoAdapter` and a Redis service in compose; keep `EventPublisher` as is, since the adapter fans out the `server.to(room)` emits. Run nginx with `ip_hash` only if long-polling fallback is kept. | M |
| W2 | **Comment mirroring bypasses the outbox.** `card.commented` is handled by a fire-and-forget listener with a 5 s budget and no retry; only `TRANSITION_ISSUE` is registered in the outbox. A Jira outage loses the comment (it stays `syncedToJira = false` with a `FAILED` sync log). | [`jira-comment-sync.listener.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/application/jira-comment-sync.listener.ts), [`jira-comment-sync.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/application/jira-comment-sync.service.ts) | NFR-REL-2 is met for status changes only; comments silently diverge. | Register an `ADD_COMMENT` operation in the existing handler registry and enqueue from `CommentsService` inside the comment transaction. Make the handler idempotent: the service already marks a sent-but-aborted POST as unknown to avoid duplicates, so store the Jira comment id and skip when set. | M |
| W3 | **Inbound sync covers status only.** The webhook parser ignores every event except `jira:issue_updated` with a `status` changelog item; comments, summary and assignee changes made in Jira never reach the board. | [`jira-webhook-payload.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/application/jira-webhook-payload.ts) | Boards drift from Jira; see extension E2. | See E2. | M |
| W4 | **No refresh tokens, no revocation.** Login returns one access token (default and maximum 1 h, `JWT_EXPIRES_IN`); the API has only `register`, `login`, `me`. The `refreshTokenHash` column was dropped in the modular restructure. The frontend keeps the token in `sessionStorage`. | [`auth.controller.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/auth/presentation/auth.controller.ts), [`1791053289431-ModularRestructure.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/database/migrations/1791053289431-ModularRestructure.ts), [`validation.schema.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/config/validation.schema.ts), [`token-storage.ts`](https://github.com/inryceu/3-course-sd-lifecycle-fe/blob/main/src/api/token-storage.ts) (frontend repo) | Users are signed out hourly mid-work; a leaked token cannot be revoked before it expires; no logout or password change invalidates sessions. | Short access token (10-15 min) plus a rotating opaque refresh token in an `HttpOnly; Secure; SameSite=Strict` cookie, stored hashed in a `refresh_tokens` table (`user_id`, `family_id`, `expires_at`, `revoked_at`); `POST /auth/refresh`, `POST /auth/logout`; reuse of a rotated token revokes its family. Needs a matching change in the frontend `AuthContext` and the socket handshake. | M |
| W5 | **Rate limiting is per instance.** `ThrottlerModule.forRoot` has no storage option, so counters are in memory: N replicas allow N times the limit and a restart resets them. The key is the client address, which behind nginx depends on `TRUST_PROXY`. | [`app.module.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/app.module.ts), [`rate-limits.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/config/rate-limits.ts) | Brute-force protection on `/auth/login` weakens exactly when the system is scaled out. | Redis `ThrottlerStorage` (same Redis as W1); additionally key login limits by normalised e-mail so one account cannot be attacked from many addresses. | S (after W1's Redis) |
| W6 | **500-user target never measured.** Only a 10-VU smoke and a 20-socket soak ran (typical p95 about 31-34 ms); the table row for the full run is empty, and the script thresholds exist but have never been judged at scale. Risk R7 already says a laptop cannot do it. | [`docs/testing/load-test.md`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/docs/testing/load-test.md), [`docs/process.md`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/docs/process.md) | NFR-PERF-2 and NFR-SCA-1 are unproven; the unpaginated board detail (W9) and a single Node process are the likely limits. | Run the existing `mixed.js` and `websockets.js` on a separate load-generator VM against a 2 vCPU / 4 GB stack, record the numbers and hardware in the table that already exists, and make the p95 and socket results a release gate for v1.x. | S-M |
| W7 | **TLS is self-signed only.** The only certificate tooling is a script that says "NOT for production"; real Atlassian callbacks over HTTPS and a CA-issued certificate were not verified. | [`generate-self-signed-cert.sh`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/nginx/generate-self-signed-cert.sh), [`docs/tls-verification.md`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/docs/tls-verification.md) | Browsers warn; Jira Cloud webhooks need a publicly reachable HTTPS endpoint, so inbound sync on a public host needs a certificate Atlassian accepts. | Put the stack behind a public name with Let's Encrypt (certbot or Caddy in front of nginx), mount the certificate instead of generating one, add HSTS on the HTTPS server, and repeat the TLS record with a real Jira webhook. | S |
| W8 | **Availability is unmeasured and backups are local.** `/health/alive` and `/ready` exist, but there is no external uptime probe, metrics endpoint or alert (NFR-REL-1 is "not measured"). Backups run daily but live in a named volume on the database host; the runbook itself says `down -v` deletes them. | [`health.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/health/application/health.service.ts), [`docs/runbooks/db-restore.md`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/docs/runbooks/db-restore.md) | A month's availability cannot be reported; a lost host loses data and backups together. | External probe on `/ready` (UptimeRobot-class, 1 min) with alert; `prom-client` metrics (`http_request_duration`, outbox depth by status, dead-letter count) on an internal port; copy the dump off-host (S3-compatible bucket) in `db-backup.sh`; test a restore monthly. | S |
| W9 | **No audit log.** Role changes, member removal, board and comment deletion, and Jira (dis)connection leave no record; only Jira traffic has logs (`sync_logs`, `sync_conflict_log`). | no audit table in [`src/database/migrations`](https://github.com/inryceu/3-course-sd-lifecycle-be/tree/main/src/database/migrations) | Cannot answer "who removed this member / deleted this board". | See E4. | M |
| W10 | **Board detail is one unbounded graph query.** `BoardsService.get` loads `columns -> cards -> labels` in a single TypeORM query with no limit. | [`boards.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/boards/application/boards.service.ts) | Row multiplication (cards x labels) grows with board size; the 100-card case measured 381-451 ms end to end, a 1000-card board is untested. | See O3. | S |
| W11 | **Hot-query indexes are missing** (details in section 3, O1): `sync_logs`, the deadline-reminder scan, `jira_connections` site lookup. | migrations and entities listed in O1 | Slow admin screens and a growing reminder scan as data accumulates. | See O1. | S |
| W12 | **Unbounded growth of `sync_logs`.** The outbox purges `SENT` rows after a retention period, but nothing deletes old `sync_logs`; the Jira webhook and OAuth tables have expiry cleanup. | [`outbox.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/common/outbox/outbox.service.ts) (`purgeSent`) | Table and its `jsonb` payloads grow for the life of the system, and the join in W11 slows with them. | Daily purge of `sync_logs` older than a configurable number of days (default 90), in the outbox worker's maintenance tick. | S |

Documentation drift found on the way (not a code defect): the frontend README traceability table at `main` still lists NFR-REL-2 as not met ("outbox in review"), NFR-MNT-1 as not implemented and NFR-PERF-2 as having no load test, while KAN-46, KAN-53 and KAN-64 are merged. KAN-68 should refresh those rows.

## 2. Functional extensions

All extensions respect the module rules in [`module-structure.md`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/docs/architecture/module-structure.md): no cross-module entity imports, ids instead of foreign keys, events only for fan-out.

### E1. E-mail notifications (M)

- **Today:** notifications are rows in `notifications` plus a `notification.created` realtime event, created by the deadline reminder and the outbox dead-letter listener ([`notifications.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/boards/application/notifications.service.ts)).
- **Change:** `boards` stays the owner of notification rows. Add an `email` delivery channel: a `NotificationMailer` port in `boards/application` and an SMTP/SES adapter in `infrastructure`. Do not send inside the request: enqueue a `SEND_EMAIL` row in the existing outbox (generic table, new operation), so retries, backoff and dead-letter come for free.
- **Data:** `users.email_notifications boolean default true`, or a `notification_preferences(user_id, type, channel, enabled)` table when per-type control is wanted; `notifications.emailed_at timestamptz null`.
- **Also:** unsubscribe link (signed token), template per `type`, e-mail verification of the address (none exists today: `register` accepts any address).
- **Risks:** deliverability (SPF/DKIM on the sending domain); leaking card titles to a mailbox the user no longer controls; mail provider outage must not block the API (hence the outbox).

### E2. Inbound comment sync, Jira to BoardSync (M-L)

- **Today:** comments flow board to Jira only; the webhook path handles `status` changes ([`jira-webhook-payload.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/application/jira-webhook-payload.ts)). `origin: 'jira'` already exists on events to stop loops.
- **Change:** extend `parseJiraWebhookPayload` with `comment_created` / `comment_updated` / `comment_deleted`; add a `JiraCommentInboundService` in `jira-sync` that resolves the card from `jira_issue_mappings` and calls a new `BOARDS_FACADE.addExternalComment(...)` (a port method, not a repository), which saves the comment and publishes `card.commented` with `origin: 'jira'` so realtime updates and the outbound mirror ignores it. Reuse the existing delivery de-duplication and watermark tables.
- **Data:** `comments.jira_comment_id varchar null` with a unique index `(card_id, jira_comment_id) WHERE jira_comment_id IS NOT NULL` (this also gives W2's idempotency); `comments.author_id` becomes nullable plus `comments.external_author_name` for Jira users with no BoardSync account; ADF is converted by the existing `adf-to-plain-text` helper.
- **Risks:** author mapping (Jira account id to BoardSync user, usually unmatched); edit/delete semantics and loops (a mirrored comment returning as an inbound event must be recognised by `jira_comment_id`); the real webhook payload format has not been confirmed against a live site (KAN-54 checklist, open item), so the first step is a sandbox capture.

### E3. Several Jira projects per board (M-L)

- **Today:** one connection, one webhook and one project key per board: `UQ_jira_connections_board`, `UQ_jira_webhooks_board`, `boards.jiraProjectKey` ([`jira-connection.entity.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/infrastructure/persistence/jira-connection.entity.ts), [`jira-webhook.entity.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/infrastructure/persistence/jira-webhook.entity.ts)). Issue mappings already carry `jiraProjectKey`.
- **Change:** move the project binding out of `boards` into `jira-sync`: new `jira_board_projects(id, board_id, connection_id, project_key, ...)`. Drop the unique-per-board constraints on connections and webhooks, replace with unique `(board_id, project_key)`. Status mappings (`UQ_jira_status_mappings_board_status`) become per project: add `project_key`. Import, status sync, conflict detection and webhook lookups take a `(boardId, projectKey)` pair; the card-to-issue mapping already identifies the project. API: `/boards/:id/jira/projects` CRUD; the old single-project endpoints stay as a compatibility alias for the first binding.
- **Migration:** backfill one `jira_board_projects` row per existing connection; keep `boards.jira_project_key` readable for one release.
- **Risks:** this is the widest change of the list (every Jira service and the OpenAPI contract); one Jira site per connection must be decided (several sites per board means several connections); status names collide across projects, so the mapping UI needs a project selector; `connectedBoardsOfSite` scanning grows (see O1).

### E4. Audit log (M)

- **Change:** a new `audit` capability in `src/common` is wrong (the kernel must not own domain data); instead add an `audit` module that only listens to events and is read through its own controller. Every mutation of interest already publishes a typed event with `boardId`, `actorId`, `origin` ([`domain-events.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/common/events/domain-events.ts)); events that do not exist yet (member role change, member removed, board deleted, Jira connected/disconnected, login failures) need adding to `boards`, `jira-sync` and `auth`.
- **Data:** `audit_log(id uuid, occurred_at timestamptz, board_id uuid null, actor_id uuid null, origin text, action text, target_type text, target_id uuid, details jsonb)`, indexes `(board_id, occurred_at DESC, id DESC)` and `(actor_id, occurred_at DESC)`; append-only (no UPDATE/DELETE grants for the app role in production); `GET /boards/:id/audit` for admins, cursor-paged like sync logs.
- **Risk:** the listener is fan-out, so the event bus' "publish never rejects" rule means an audit row can be lost on a crash between commit and publish. If the log must be complete (compliance), write the row in the same transaction as the change instead, through a `boards` port, and accept the coupling; otherwise accept best-effort and say so. Also: PII in `details` (mask e-mails), retention policy.

### E5. SSO (L)

- **Today:** local e-mail + bcrypt password, HS256 JWT ([`auth.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/auth/application/auth.service.ts)). `AuthFacade` is the only door other modules use, so identity can change inside `auth` without touching them.
- **Change:** OIDC authorization-code + PKCE (Google Workspace / Microsoft Entra / Okta) in `auth`: `GET /auth/sso/:provider/start`, `/callback`; on success find or create the user and issue the same BoardSync JWT (or the W4 token pair), so `jwt.strategy.ts`, guards and sockets stay unchanged. Do W4 first so SSO sessions can be refreshed and revoked.
- **Data:** `user_identities(id, user_id, provider, subject, email, created_at)` with unique `(provider, subject)`; `users.password_hash` nullable for SSO-only users; optional `users.email_verified_at`.
- **Risks:** account linking by e-mail is an account-takeover vector unless the IdP asserts `email_verified`; the frontend needs a "Sign in with ..." flow and redirect handling; tenant restriction (allowed e-mail domains) and role mapping from IdP groups are product decisions; SCIM/de-provisioning is out of scope and should be said so.

## 3. Optimisations and architecture options

### O1. Indexes (S)

Existing indexes were read from the entities and the migrations. The ones below do not exist and serve a concrete query.

| Missing index | Query it serves | Why it matters |
| --- | --- | --- |
| `sync_logs (board_id, "createdAt" DESC, id DESC)` (denormalise `board_id` as `sync_conflict_log` and `sync_outbox` already do, backfill from the mapping) and, regardless, `sync_logs (mapping_id)` | `GET /jira/sync-logs`: `JOIN jira_issue_mappings m ... WHERE m.board_id = $1 ORDER BY l."createdAt" DESC, l.id DESC LIMIT n` plus the keyset cursor ([`jira-sync-logs.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/application/jira-sync-logs.service.ts)) | `sync_logs` has no index at all except its primary key ([`InitialSchema`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/database/migrations/1790891436548-InitialSchema.ts)): the join and sort scan the table, and `ON DELETE CASCADE` from `jira_issue_mappings` scans it on every mapping delete |
| `cards (deadline) WHERE assignee_id IS NOT NULL AND reminder_sent_at IS NULL` (partial) | the reminder tick: `UPDATE cards SET reminder_sent_at = $1 WHERE assignee_id IS NOT NULL AND reminder_sent_at IS NULL AND deadline > $1 AND deadline <= $2` ([`deadline-reminders.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/boards/application/deadline-reminders.service.ts)) | runs every tick on every instance; today it is a sequential scan of `cards`, whose indexes are only `(column_id, position)`, `(board_id)` and the Jira-key unique ([`card.entity.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/boards/infrastructure/persistence/card.entity.ts)); the partial index stays tiny because rows leave it when claimed |
| `jira_connections ("cloudId")` | `connectedBoardsOfSite` loads every connection on each webhook delivery and filters in memory ([`jira-webhook.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/application/jira-webhook.service.ts); the code carries a `ponytail:` note about exactly this) | webhook traffic is the only unauthenticated-rate path; cost grows with the number of connected boards. Match on `cloudId` extracted from `issue.self`, fall back to `siteUrl` |
| `jira_issue_mappings (board_id, card_id)` | comment sync, status sync and the conflict detector look up `WHERE board_id = $1 AND card_id = $2` ([`jira-comment-sync.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/application/jira-comment-sync.service.ts), [`jira-sync-conflict.detector.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/jira-sync/application/jira-sync-conflict.detector.ts)) | today served by the `(board_id)` index and a filter; low gain until boards hold thousands of linked cards, hence last in the list |

Do not add: indexes on `comments` (`IDX_comments_card` already matches the keyset order), `notifications` (`IDX_notifications_recipient_created` matches the list query), or `users.email` (unique already). Create indexes with `CREATE INDEX CONCURRENTLY` in a migration with `transaction = false` once tables are large; check each with `EXPLAIN (ANALYZE, BUFFERS)` on seeded data before merging.

### O2. Caching (M)

- **What is worth caching:** membership/role lookups. Every request goes through `BoardAccessGuard` and `BoardAccessService.requireMember`, one `board_memberships` query by `(boardId, userId)` that hits `UQ_board_memberships_board_user` ([`board-access.service.ts`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/src/modules/boards/application/board-access.service.ts)). It is cheap, so do not cache before the 500-VU run (W6) shows it in a profile; a per-request memo is enough.
- **What to avoid:** caching board detail in a shared cache. Invalidation would have to follow every card, column, label and member event; the realtime path already knows all of them, so an `ETag` per board (hash of `max(updatedAt)` plus counts, 304 on `If-None-Match`) gives most of the benefit without a cache to keep coherent.
- **Where Redis (from W1/W5) helps without new risk:** throttler storage, socket adapter, and a short TTL (5-10 s) cache for Jira status lists (`jira-status-mapping.service.ts` calls Jira for the board's project statuses), which also eases Atlassian rate limits (risk R2).

### O3. Read models (S-M)

- **Board snapshot:** replace the single `columns -> cards -> labels` graph query in `BoardsService.get` with three flat queries (columns by `board_id`, cards by `board_id` using `IDX_cards_board`, labels via `card_labels`) assembled in memory. This removes the row multiplication, keeps the response identical (the OpenAPI response validation in e2e guards that) and needs no schema change. If boards pass a few thousand cards, return only the first N cards per column plus `GET /columns/:id/cards` paging.
- **Notification unread counter:** not needed yet (no unread-count endpoint exists). Add `notifications (recipient_id) WHERE read_at IS NULL` only when one is introduced.
- **Sync dashboard:** a materialised `jira_sync_stats` (per board: counts by status in the last 24 h, oldest pending outbox row) refreshed by the outbox maintenance tick would serve an admin health page; `IDX_sync_outbox_board_status_created` already supports the live version for now, so this is optional.

### O4. Architecture options

| Option | What it means | When it fits |
| --- | --- | --- |
| **A. Stay a modular monolith, scale out** | N identical replicas behind nginx; Redis for sockets and throttling (W1, W5); everything else already tolerates replicas (outbox claiming, reminder claiming, DB-level uniqueness). | Default. Covers the 500-user target if the load test passes. |
| **B. Extract `jira-sync`** | Separate deployable, below. | When the triggers listed at the end are met. |
| **C. Event bus on a broker** | Replace `EventEmitter` with Redis Streams / NATS behind the existing `EVENT_PUBLISHER` port; consumers (`realtime`, `jira-sync`, `audit`, `email`) become independent subscribers. | Prerequisite for B and for E1/E4 at volume; the port makes it a localised change. |

#### Extracting `jira-sync` as the course `ARCHITECTURE.md` anticipates

`ARCHITECTURE.md` (course docs) chooses the modular monolith and names `jira-sync` as the most isolated and potentially most loaded module to extract later if real load justifies it. The boundaries enforced by [`eslint-boundaries.js`](https://github.com/inryceu/3-course-sd-lifecycle-be/blob/main/eslint-boundaries.js) were drawn for this.

**What moves**

- Code: all of `src/modules/jira-sync` (OAuth, token vault, gateway client, import, status/comment sync, conflicts, webhook intake and lifecycle, outbox admin).
- Tables, with their data: `jira_connections`, `jira_oauth_states`, `jira_issue_mappings`, `jira_status_mappings`, `jira_webhooks`, `jira_webhook_deliveries`, `sync_logs`, `sync_conflict_log`. They are already free of foreign keys to other modules (ids only), so a separate database is possible. `TOKEN_ENCRYPTION_KEY` and `WEBHOOK_SECRET` move with them.
- Public endpoints under `/api/v1/jira/*` stay behind the same nginx host (path routing), so the frontend and OpenAPI contract do not change.

**What stays and how the seams are replaced**

| Seam today | After extraction |
| --- | --- |
| `jira-sync` imports `AUTH_FACADE` (verify token, get user) and `BOARDS_FACADE` (member role) in-process | `jira-sync` validates the JWT itself (shared public key; switch to RS256/JWKS, since HS256 would share the signing secret) and calls `boards` over an internal HTTP/gRPC API for `getMemberRole`, cached for seconds. These two ports are the only synchronous dependencies |
| `boards` publishes `card.moved`, `card.commented`, ... on the in-process bus; `jira-sync` listens | events go through a broker (option C). `origin: 'user' \| 'jira'` is already in every event and keeps loop prevention working across the boundary |
| `boards` writes `sync_outbox` rows **inside its own transaction** (`CardsService` uses `OutboxService.enqueue`) and `jira-sync` registers the handler | this is the delicate part: the outbox table can no longer be shared. Keep the transactional write in `boards`' database as a **publisher outbox** (rename to `event_outbox`, a relay publishes rows to the broker), and give `jira-sync` its own **inbox/work queue** table with de-duplication by event id and its current retry, backoff, dead-letter and `sequence` ordering. Delivery becomes at-least-once on both hops, so handlers must stay idempotent (they largely are: unique `card_id`+operation pending index, watermark, delivery keys) |
| `jira-sync` publishes `origin: 'jira'` events that `realtime` and `boards` consume (webhook-driven status moves) | `jira-sync` calls a `boards` command API (`moveCardFromJira`) instead of touching cards, then `boards` publishes the event. Direct DB access across the boundary is not allowed |
| `OutboxService` and the worker in `common/outbox` | the generic engine is duplicated or published as an internal package used by both services |

**Deployment**

- New container `jira-sync` and its own Postgres schema/database (or a separate schema with a separate role as the first, cheaper step); new compose service, health endpoints, backup job and `docker-compose.prod.yml` entry; CI builds two images; Newman, Playwright and e2e suites need a two-service fixture. The Jira webhook URL must reach the new service.
- Contract tests between the two services (the existing `jest-openapi` setup extends naturally) replace today's in-process tests of the ports.

**Failure modes and trade-offs**

| | Monolith (today) | Extracted |
| --- | --- | --- |
| Jira outage or slow Jira | threads and the 5 s budget are shared with the API process; the outbox absorbs status writes | cannot starve the API at all: the strongest argument for extraction |
| `jira-sync` crash / redeploy | API restarts too | board API stays up; events queue at the broker/outbox and replay; Jira sync is delayed, not lost. Webhooks arriving during the outage are lost unless Jira retries or a polling reconciliation exists (add one) |
| `boards` down | n/a | `jira-sync` cannot authorise requests (role lookup) and cannot apply webhook moves; it must degrade to 503 and keep its queue |
| Consistency | one transaction covers card move and outbox row | board commit and publish are two steps (relay lag adds latency to the 5 s propagation budget, NFR-PERF-3); ordering per card must be preserved with a partition key or the `sequence` column |
| Operations | one deployable, one log stream | two deployables, broker, distributed tracing needed (correlation id on every event), twice the CI and runbooks |
| Team | four developers, one owner of the Jira path | needs an owner on-call for the second service |

**When it is worth it:** not now (the smoke tests show a single process at about 31 ms p95, W6 is unmeasured, and the team and release process are sized for one deployable). Extract when at least two of these hold: the load test or production shows Jira latency or outbox backlog degrading board API latency; Jira calls need to scale or be deployed independently (many connected boards, many webhooks); a different team or release cadence owns the integration; a second integration (GitHub, Linear) would reuse the same sync engine and justify a generic "integrations" service. Before that, the cheaper steps are option A, W2 and a polling reconciliation job, and keeping the lint boundaries strict so extraction stays possible.

## 4. Prioritised roadmap

Priority 1 = do first. Dependencies name items from this document.

| Priority | Item | Effort | Depends on |
| --- | --- | --- | --- |
| 1 | W6: run the full 500-VU and 500-socket load test on a dedicated machine, record the table | S-M | none |
| 1 | O1 + W12: add `sync_logs`, reminder and `cloudId` indexes; purge old `sync_logs` | S | none |
| 1 | W8: uptime probe on `/ready`, basic metrics, off-host backup copy | S | none |
| 1 | W7: CA-issued certificate on a public name, HSTS, real Jira webhook check | S | a public host |
| 2 | W2: comment mirroring through the outbox (`ADD_COMMENT`, idempotent) | M | none |
| 2 | W4: refresh tokens with rotation, logout, revocation | M | frontend change |
| 2 | O3 / W10: flat board snapshot queries, ETag | S-M | W6 result to confirm |
| 3 | W1 + W5: Redis, Socket.IO adapter, throttler storage | M | decision to run more than one replica |
| 3 | E1: e-mail notifications via outbox | M | mail provider, address verification |
| 3 | E4: audit log (listener, best-effort first) | M | new events in `auth`/`boards` |
| 4 | E2: inbound comment sync | M-L | W2 (idempotency column), live webhook payload capture |
| 4 | E3: several Jira projects per board | M-L | design decision on one vs many sites |
| 5 | E5: SSO (OIDC) | L | W4 |
| 5 | O4-B: extract `jira-sync` | L | O4-C broker, RS256/JWKS, triggers in section 3 |
