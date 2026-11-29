# Proposal

## Why

The v1.0.0 release audit (`audit-core.md`, `audit-sec.md`) found four defects in the Jira sync:

- **C-5 / SEC-1**: deleting a board left its Jira connection (encrypted OAuth tokens), the registered webhook, status and issue mappings, conflicts, OAuth states, queued outbox rows and notifications. The webhook sweep kept refreshing the orphan webhook with those tokens, and the admin could no longer disconnect (no membership, 404). Deleting a card left its issue mapping, so `GET /jira/mappings` listed links to missing cards.
- **C-6**: the webhook watermark check-and-set and the card move were separate statements, so an older delivery waiting on the board lock could be applied after a newer one and leave the card in the older column.
- **C-7**: resolving a conflict for BoardSync called Jira directly, outside the outbox's per-card ordering, so a queued move of the same card could land after it.
- **P-2**: `sync_logs` had no index besides the primary key and no retention, so every per-mapping lookup scanned the whole, ever-growing table. A cursor that no longer exists returned an empty page instead of 400 (JS-5).

## What Changes

- New server-internal events `board.deleted` and `card.deleted` (not sent to sockets). `jira-sync` deletes its rows for the board or card in one transaction; for a board it first deregisters the Jira webhook through the gateway (new `deleteWebhooks`, best effort, 5 s budget) in the background, so the board delete never waits for Atlassian. The boards module deletes the board's notifications in the board's own transaction.
- The webhook sweep purges the Jira data of a board that no longer exists (an event lost to a crash) instead of refreshing its webhook.
- `BoardsFacade.moveCardFromExternal` takes an optional `precondition(manager)` that runs in the move's transaction under the board lock. The webhook receiver does the watermark compare-and-set and the conflict bookkeeping there; a failed move rolls the watermark back, so the separate restore step is gone.
- Resolving a conflict with `boardsync` claims the conflict, enqueues a `TRANSITION_ISSUE` outbox row (marked `resolvesConflictId`) and moves the card back in one transaction, then wakes the worker. The handler lets only a Jira change made after the resolution win over such a row.
- Migration `SyncLogsMappingIndex`: `sync_logs (mapping_id, "createdAt" DESC, id DESC)`. Retention: the 6-hourly webhook sweep deletes rows older than `SYNC_LOG_RETENTION_DAYS` (default 30, Joi-validated).
- `GET /jira/sync-logs` answers 400 for a cursor that is not a log of the board.

Why no foreign keys: `docs/architecture/module-structure.md` forbids FKs across modules, and the `jira_issue_mappings` FKs to `boards`/`cards` were removed on purpose by `ModularRestructure`. An FK-based cascade would also not deregister the remote webhook. A `board_id` column on `sync_logs` (for a board-ordered index) is not added: the list joins through `jira_issue_mappings`, which is indexed by board, and the new mapping index serves each mapping's newest-first scan.

## Capabilities

### New Capabilities

- None

### Modified Capabilities

- `jira-oauth-connection`: deleting a board removes its connection and deregisters its webhook.
- `jira-webhook-sync`: the watermark is checked inside the move; the sweep drops orphan webhooks.
- `jira-sync-conflicts`: a BoardSync resolution goes through the outbox.
- `jira-sync-logs`: retention, index, stale cursor 400.
- `event-bus`: internal `board.deleted` / `card.deleted` events.

## Impact

- Code: `boards.service.ts`, `cards.service.ts`, `boards-facade.port.ts`, `jira-webhook.service.ts`, `jira-sync-conflict.detector.ts`, `jira-sync-conflicts.service.ts`, `jira-status-sync-outbox.handler.ts`, `jira-webhook-lifecycle.service.ts`, new `jira-data-cleanup.service.ts`, gateway `deleteWebhooks`, new migration, config `SYNC_LOG_RETENTION_DAYS`.
- API: no request or response shape changes. `POST /jira/conflicts/{id}/resolve` with `boardsync` no longer answers 502 on a Jira failure (the outbox retries and dead-letters with a `jira.sync.failed` notification); 502 stays documented for `jira`. `GET /jira/sync-logs` 400 for a stale cursor was already in the contract.
- Tests: `test/jira-audit-fixes.e2e-spec.ts` with the signed-webhook harness `test/jira-harness.ts`; unit tests for the cleanup service, sweep, handler and gateway.
