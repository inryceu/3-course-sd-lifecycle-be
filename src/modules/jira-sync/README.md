# Jira Sync Module

This module links boards and cards to Jira issues and mirrors selected outbound changes.

## Comment mirroring

Comment mirrors go through the durable outbox (KAN-69), like card moves. `CommentsService.create` writes the comment and, for a card with a `jiraIssueKey` on a board with a `jiraProjectKey`, one `ADD_COMMENT` `sync_outbox` row in the same transaction; `POST /cards/{cardId}/comments` makes no Jira call. `JiraCommentSyncListener` only wakes the worker after a user comment.

`JiraCommentSyncService` is the `ADD_COMMENT` handler. Per attempt it:

1. Finds the card's issue through `jira_issue_mappings` by `boardId` + `cardId`. Without a mapping the row ends `SENT`/`unlinked` with no Jira call and no sync-log row.
2. Resolves the author through `AUTH_FACADE.getUserById`. The Jira ADF body is exactly `[BoardSync] <displayName>: <text>`. A missing, blank, or failed lookup uses `Unknown user`.
3. On a retried row only (`attempts > 0`, or an earlier attempt of this row in the sync log, which survives an Admin requeue), reads the issue's 50 newest comments: one with the same plain text whose id is not already the `jiraCommentId` of another success log of this mapping is the comment an earlier, unanswered POST created. The attempt then ends `SUCCESS` with `outcome: 'already-posted'` and posts nothing.
4. Otherwise calls `JiraGateway.addComment` once within the outbox attempt budget (5 s; skipped below 250 ms).
5. On success, calls `BOARDS_FACADE.markCommentSynced(cardId, commentId)` and writes one `TO_JIRA`/`SUCCESS` row.
6. On failure, leaves `syncedToJira` false, writes one `TO_JIRA`/`FAILED` row and returns a retryable or permanent outbox failure.

Comment rows are never coalesced, superseded or merged on requeue; they reach Jira in creation order after the earlier rows of their card. A dead row notifies the board Admins and the author (`jira.sync.failed`) and is requeued through the Admin outbox API.

## Sync-log payloads

Every row carries `outboxId`, `attempt`, `commentId`, `cardId`, `issueKey` and `latencyMs`, uses the `TO_JIRA` direction and the card-issue mapping id as `mappingId`. Success rows add `jiraCommentId` (and `outcome: 'already-posted'` when found instead of posted). Failure rows add a stable `reason`, `errorCode`, `retryable` and the row-level `errorMessage`.

Stable failure reasons are `invalid issue key`, `issue not found`, `missing scope` (all dead-lettered), `not connected`, `deadline exceeded`, `jira error` and `sync failed` (retried). A request that timed out after it was sent also carries `outcome: 'unknown'`; the retry looks for the comment before posting. Comment text is never written to application logs or sync-log payloads (the outbox row's payload holds it until retention purges the `SENT` row).

If the local synced-state update fails after Jira accepted the comment, the handler logs that local error but still writes the success row: Jira already holds the comment, and `jiraCommentId` is the reconciliation source.

Known limits: the duplicate check is text based, so a retry after the author renamed themselves posts again; an issue that gets more than 50 comments between a failed attempt and its retry can get a duplicate. A comment deleted locally after it was queued is still mirrored.
