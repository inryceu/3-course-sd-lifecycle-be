## Why

T-58 (KAN-69) fixes the Highest/High `jira-sync` defects found by the Sprint 6-8 test campaign and
reviews. One High defect is open: comment mirroring (KAN-44) still calls Jira directly from a
fire-and-forget listener. During a Jira outage, or after a crash between the comment insert and the
call, the mirror is lost for good: it is logged as `FAILED` and nothing retries it. This breaks
NFR-REL-2 ("outbound changes must not be lost while Jira is unavailable"), which KAN-46 implemented for
card moves only (review of #93, Should fix 6; KAN-54 follow-up 1).

A Medium defect is fixed on the way because the new handler needs the same code: the gateway throws
`JiraRateLimitedError` for a 429 it does not absorb, but the outbox handler only maps a `JiraClientError`
with status 429 to `rate_limited`, so `Retry-After` never reaches the worker and the row is retried
after a plain backoff (review of #102). The spec scenario "Retry-After is honoured" was not met.

## What Changes

- `CommentsService.create` writes the comment and, for a card with a `jiraIssueKey` on a board with a
  `jiraProjectKey`, one `ADD_COMMENT` `sync_outbox` row in the same transaction. The request still
  makes no Jira call; the listener only wakes the outbox worker.
- `JiraCommentSyncService` becomes the `ADD_COMMENT` outbox handler: one Jira call per attempt, the
  same body format, sync-log row, failure reasons and `syncedToJira` flag as before.
- No duplicate Jira comments on retry: a retried row (`attempts > 0`) first reads the issue's newest
  comments and treats a BoardSync comment with the same text that is not already recorded for another
  comment as the result of the earlier attempt.
- `ADD_COMMENT` rows are never coalesced, superseded or merged on requeue (every comment is its own
  intent). Migration: the partial unique index `UQ_sync_outbox_card_operation_pending` is limited to
  `TRANSITION_ISSUE`.
- Dead-lettered `ADD_COMMENT` rows notify the board Admins and the comment author (`jira.sync.failed`),
  like transitions.
- Both handlers map `JiraRateLimitedError` to a retryable `rate_limited` failure with
  `delayMs = Retry-After` (clamped by the worker).
- OpenAPI: `OutboxEntry.operation` and the `jira.sync.failed` description name `ADD_COMMENT`. No
  response shape changes.

### Non-goals

- Inbound (Jira to BoardSync) comment sync.
- Editing or deleting mirrored comments in Jira.
- A Jira comment property as a dedup marker (it cannot be read back with the comment list in one call).

## Capabilities

### Modified Capabilities

- `jira-comment-sync`: mirroring goes through the durable outbox with retries and duplicate-safe
  re-attempts; the "at most once" requirement is replaced.
- `jira-status-sync`: the outbox registry gains `ADD_COMMENT`; coalescing, supersede and requeue merge
  apply only to `TRANSITION_ISSUE`; dead-letter notifications cover `ADD_COMMENT`; `Retry-After` from
  the gateway's rate-limit error reaches the worker.

## Impact

- Code: `boards/application/comments.service.ts`, `jira-sync/application/jira-comment-sync.*`,
  `jira-status-sync-outbox.handler.ts`, `jira-outbox-dead-letter.listener.ts`, `common/outbox/*`,
  `jira-gateway.port.ts` / http client (`timeBudgetMs` on `getComments`).
- DB: one migration (index predicate only, no data change).
- API: description only.
