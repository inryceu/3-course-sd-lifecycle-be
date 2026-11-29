## 1. Tests first (red)

- [x] 1.1 e2e: a comment on a linked card while Jira is down is queued (`ADD_COMMENT` row `PENDING`), and is posted exactly once after Jira is back
- [x] 1.2 e2e: two comments on one card while Jira is down are two rows, both posted in order
- [x] 1.3 unit: a retried row whose earlier POST landed does not post again (`already-posted`)
- [x] 1.4 unit: `JiraRateLimitedError` maps to `rate_limited` with `delayMs` from `Retry-After` (both handlers)
- [x] 1.5 outbox e2e: `ADD_COMMENT` rows are not coalesced, superseded or merged on requeue

## 2. Implementation

- [x] 2.1 Migration: limit `UQ_sync_outbox_card_operation_pending` to `TRANSITION_ISSUE`; entity index predicate
- [x] 2.2 `OutboxService`: plain insert for non-coalescing operations; supersede and requeue merge only for `TRANSITION_ISSUE`
- [x] 2.3 `CommentsService.create`: enqueue `ADD_COMMENT` in the comment transaction
- [x] 2.4 `JiraCommentSyncService` as the `ADD_COMMENT` handler with the duplicate check; listener only kicks the worker
- [x] 2.5 Dead-letter listener handles `ADD_COMMENT`
- [x] 2.6 `JiraRateLimitedError` mapping in the status handler
- [x] 2.7 OpenAPI descriptions, `docs/jira-status-sync.md`, module README

## 3. Verify

- [x] 3.1 typecheck, lint, `pnpm test:cov`, `pnpm test:e2e` (own Postgres), `api:validate`, `openspec validate --specs --strict`

## Evidence

- Red first (commit `602d520`): 3 outbox e2e, 5 comment-sync e2e and 1 handler unit test failed on `dev` (coalesced `true`, superseded `SENT`, merged payload, no `ADD_COMMENT` row, no `delayMs`).
- Green: `pnpm test:cov` 793 unit tests (dev 781), lines 81.49 % (dev 81.34 %), all per-service rules met, `jira-comment-sync.service.ts` and `comments.service.ts` 100 %; `pnpm test:e2e` 29 suites / 219 tests on Postgres 16.
- Mutation probes, all killed: retry dedup check disabled (2 unit tests fail), dedup query not scoped to the mapping (1), supersede not limited to `TRANSITION_ISSUE` (outbox e2e).
- Live: built backend on a private port and Postgres, linked card without a Jira connection: `POST /comments` 201 in 43 ms, `ADD_COMMENT` row `PENDING` retried with backoff (`not_connected`, one `FAILED` log per attempt), listed by `GET /jira/sync/outbox`.
