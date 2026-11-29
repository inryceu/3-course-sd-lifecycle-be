## 1. Tests first (red)

- [ ] 1.1 e2e: a comment on a linked card while Jira is down is queued (`ADD_COMMENT` row `PENDING`), and is posted exactly once after Jira is back
- [ ] 1.2 e2e: two comments on one card while Jira is down are two rows, both posted in order
- [ ] 1.3 unit: a retried row whose earlier POST landed does not post again (`already-posted`)
- [ ] 1.4 unit: `JiraRateLimitedError` maps to `rate_limited` with `delayMs` from `Retry-After` (both handlers)
- [ ] 1.5 outbox e2e: `ADD_COMMENT` rows are not coalesced, superseded or merged on requeue

## 2. Implementation

- [ ] 2.1 Migration: limit `UQ_sync_outbox_card_operation_pending` to `TRANSITION_ISSUE`; entity index predicate
- [ ] 2.2 `OutboxService`: plain insert for non-coalescing operations; supersede and requeue merge only for `TRANSITION_ISSUE`
- [ ] 2.3 `CommentsService.create`: enqueue `ADD_COMMENT` in the comment transaction
- [ ] 2.4 `JiraCommentSyncService` as the `ADD_COMMENT` handler with the duplicate check; listener only kicks the worker
- [ ] 2.5 Dead-letter listener handles `ADD_COMMENT`
- [ ] 2.6 `JiraRateLimitedError` mapping in the status handler
- [ ] 2.7 OpenAPI descriptions, `docs/jira-status-sync.md`, module README

## 3. Verify

- [ ] 3.1 typecheck, lint, `pnpm test:cov`, `pnpm test:e2e` (own Postgres), `api:validate`, `openspec validate --specs --strict`
