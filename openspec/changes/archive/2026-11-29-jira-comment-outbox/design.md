## Context

KAN-46 added a generic outbox (`sync_outbox`, `OutboxWorker`, handler registry) and routed card moves
through it. KAN-44 comment mirroring stayed a direct call from an `@OnEvent('card.commented')` listener.
The outbox already has everything comments need (durable row in the request transaction, per-card
order, capped backoff, 24 h window, dead letter, Admin list and requeue); what it lacks is a
non-coalescing operation and an idempotent comment handler.

## Decisions

1. **Enqueue in the boards transaction, keyed on `card.jiraIssueKey`.** Same rule as card moves: the
   boards module knows the card's issue key and the board's project key, and it already depends on
   `common/outbox`. The handler still looks up the `jira_issue_mappings` row for `mappingId` and skips
   (row `SENT`, outcome `unlinked`, no Jira call, no sync log) when the mapping is gone.
2. **Payload is a snapshot.** `{ commentId, cardId, jiraIssueKey, authorId, text, occurredAt }`. The text
   is what the user posted; a later edit or delete of the local comment does not change what is
   mirrored (same as the direct call before).
3. **No coalescing for comments.** The partial unique index becomes
   `(card_id, operation) WHERE status = 'PENDING' AND operation = 'TRANSITION_ISSUE'`.
   `enqueue` uses a plain `INSERT` for every other operation. The retry/reclaim "supersede" check and
   the requeue merge are restricted to `TRANSITION_ISSUE`, otherwise a later comment would be dropped as
   `superseded`.
4. **Duplicate safety.** A POST that failed after it was sent (timeout, 5xx, network error) may have
   created the comment. Only a retried row can be in that state, so when `row.attempts > 0` the
   handler first reads the issue's newest 50 comments (`orderBy=-created`) and compares their plain
   text with the body it would post. A match whose Jira id is not already recorded as
   `jiraCommentId` in another `SUCCESS` sync log is taken as the earlier attempt's comment: the local
   comment is marked synced and the attempt is logged `SUCCESS` with `outcome: 'already-posted'`.
   First attempts do not read (no extra call on the happy path). Known limit: if the author's display
   name changes between attempts, the text differs and the comment is posted again.
5. **Ordering.** Comment and transition rows of one card share the head-of-line claim, so they reach
   Jira in the order the user made them, and a `DEAD` head blocks later rows of the card until an
   Admin requeues it (same rule as moves).
6. **Error mapping.** The comment handler keeps its stable `reason` values in the sync log and maps to
   outbox results: 404 issue, 403/`missing_scope`, invalid key and unlinked board are permanent;
   timeouts, 5xx, network, `not connected` (the Admin can reconnect within the 24 h window), and 429
   are retryable. `JiraRateLimitedError` becomes `rate_limited` with `delayMs` from `Retry-After` in
   both handlers.
7. **Dead letter.** The existing listener also handles `ADD_COMMENT`; the actor is the comment author.

## Risks

- The duplicate check is text based. Two identical comments by the same author on the same card are
  told apart by the `jiraCommentId` already recorded for the first one.
- Jira's 50 newest comments: an issue that receives more than 50 comments between a failed attempt and
  its retry could get a duplicate. Accepted.
