# Tasks

## 1. Board and card deletion (C-5 / SEC-1)

- [x] 1.1 Red e2e: board delete leaves every Jira row; sweep refreshes an orphan webhook; card delete leaves its mapping
- [x] 1.2 `board.deleted` / `card.deleted` internal events; notifications deleted with the board
- [x] 1.3 `JiraDataCleanupService`: webhook deregistration (gateway `deleteWebhooks`), one-transaction purge; sweep purges orphans

## 2. Webhook watermark (C-6)

- [x] 2.1 Red e2e with the signed-webhook harness: older delivery gated in flight ends the card in its column
- [x] 2.2 `precondition` on `moveCardFromExternal`; watermark CAS and conflict note inside the move transaction

## 3. Conflict resolution through the outbox (C-7)

- [x] 3.1 Red e2e: `boardsync` resolution calls Jira in the request
- [x] 3.2 Claim + `TRANSITION_ISSUE` row + card move in one transaction; handler honours `resolvesConflictId`

## 4. Sync logs (P-2, JS-5)

- [x] 4.1 Red e2e: index missing, no retention, stale cursor 200
- [x] 4.2 Migration `SyncLogsMappingIndex`, `SYNC_LOG_RETENTION_DAYS` purge on the sweep, 400 for a stale cursor
