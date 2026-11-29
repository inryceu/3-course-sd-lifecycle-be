# jira-comment-sync Specification

## Purpose
Mirrors user-authored card comments to the linked Jira issue with explicit BoardSync attribution, a bounded Jira call, local synced state and durable sync-log records.

## Requirements

### Requirement: Mirror only user comments on linked cards

The system SHALL queue a Jira comment mirror only for a comment created by a user request on a card that has a `jiraIssueKey` on a board with a `jiraProjectKey`: one `ADD_COMMENT` `sync_outbox` row written in the same transaction as the comment. Comments that do not come from a user request SHALL NOT be queued. When the handler finds no `jira_issue_mappings` row for the card's issue, it SHALL finish the row without a Jira call or sync-log row.

#### Scenario: User comments on a linked card

- **WHEN** a user creates a comment on a card linked to a Jira issue
- **THEN** one `PENDING` `ADD_COMMENT` row is written with the comment, and exactly one add-comment request is sent to that issue once the worker runs it

#### Scenario: Jira-originated event

- **WHEN** a `card.commented` event has origin `jira`
- **THEN** no outbox row is written and no Jira call is made

#### Scenario: Card without a Jira mapping

- **WHEN** a user comments on a card that has no Jira issue key
- **THEN** no outbox row is written, no Jira call is made and no sync-log row is written

### Requirement: Preserve the comment author in Jira

The Jira body SHALL be an ADF document containing `[BoardSync] <display name>: <text>`, using the comment author's display name. A missing, blank, or unavailable display name SHALL use `Unknown user`. A failed name lookup SHALL NOT prevent the comment from being posted. Each line of the text SHALL become its own ADF paragraph, so Jira shows the line breaks.

#### Scenario: Multi-line comment

- **WHEN** a comment text contains line breaks
- **THEN** the Jira body has one paragraph per line, with the prefix on the first

#### Scenario: Known author

- **WHEN** user `Ada Lovelace` comments `Looks good`
- **THEN** the Jira comment body text is `[BoardSync] Ada Lovelace: Looks good`

#### Scenario: Missing user

- **WHEN** the author id no longer resolves to a user
- **THEN** the Jira comment body text is `[BoardSync] Unknown user: <text>`

#### Scenario: Author lookup fails

- **WHEN** resolving the author's display name throws
- **THEN** a warning is logged, the body uses `Unknown user`, and the Jira comment is still posted

### Requirement: Mark the comment synced only after Jira accepts it

The system SHALL set the source comment's `syncedToJira` flag to true through `BOARDS_FACADE.markCommentSynced(cardId, commentId): Promise<void>` only after Jira returns a successful add-comment response, or after a retried attempt finds the comment its earlier attempt created. A failed or skipped attempt SHALL leave the flag false.

#### Scenario: Jira accepts the comment

- **WHEN** the add-comment call succeeds
- **THEN** the source comment's `syncedToJira` flag becomes true

#### Scenario: Jira rejects the comment

- **WHEN** the add-comment call fails
- **THEN** the source comment's `syncedToJira` flag remains false

### Requirement: Record every outbound comment attempt

The system SHALL write exactly one `TO_JIRA` sync-log row per `ADD_COMMENT` handler attempt that reaches a mapped issue: `SUCCESS` when Jira accepts or the earlier attempt's comment is found, `FAILED` otherwise. Every payload SHALL include `outboxId`, `attempt`, `commentId`, `cardId`, `issueKey` and `latencyMs`; success payloads SHALL include the `jiraCommentId` (and `outcome: 'already-posted'` when found instead of posted); failure payloads SHALL include `reason`, `errorCode` and `retryable`, plus `errorMessage`. `mappingId` SHALL identify the card-issue mapping.

#### Scenario: Successful attempt is logged

- **WHEN** Jira accepts a mirrored comment
- **THEN** one `TO_JIRA`/`SUCCESS` row contains the comment, card, issue, Jira comment id and latency

#### Scenario: Failed attempt is logged

- **WHEN** the add-comment call fails
- **THEN** one `TO_JIRA`/`FAILED` row contains the comment, card, issue, failure reason, error code, retryable flag, error message and latency

#### Scenario: Skipped cards are not attempts

- **WHEN** no Jira mapping exists for the card
- **THEN** no `TO_JIRA` row is written

### Requirement: Use stable failure reasons for recovery

Every failed attempt SHALL record one of `invalid issue key`, `issue not found`, `missing scope`, `not connected`, `deadline exceeded`, `jira error` or `sync failed` in `payload.reason`. `invalid issue key`, `issue not found` and `missing scope` SHALL dead-letter the row; the others SHALL be retried. When the add-comment request timed out after it was sent, the payload SHALL also carry `outcome: 'unknown'` (Jira may have stored the comment); the retry SHALL look for that comment before posting.

#### Scenario: Unknown issue

- **WHEN** Jira answers 404 for the mapped issue key
- **THEN** the failure reason is `issue not found` and the row becomes `DEAD`

#### Scenario: Missing scope

- **WHEN** the connection lacks `write:jira-work` (403 `missing_scope`)
- **THEN** the failure reason is `missing scope` and the row becomes `DEAD`

#### Scenario: Not connected

- **WHEN** the board has no Jira connection or it must be reconnected
- **THEN** the failure reason is `not connected` and the row is retried

#### Scenario: Timeout after the request was sent

- **WHEN** the add-comment request times out
- **THEN** the failure reason is `deadline exceeded`, the payload has `outcome: 'unknown'` and the row is retried

#### Scenario: Gateway failure

- **WHEN** the add-comment call fails with a typed Jira or network error
- **THEN** the failure reason is `jira error` and the row is retried

#### Scenario: Unexpected local failure

- **WHEN** a non-Jira error occurs while building or recording the attempt
- **THEN** the failure reason is `sync failed`

### Requirement: Bound comment mirroring to five seconds

Each `ADD_COMMENT` attempt SHALL give its Jira calls only the time remaining in the outbox attempt budget (5000 ms). When the remaining budget is below the minimum needed, it SHALL not start the call and SHALL record a retryable `deadline exceeded`. It SHALL warn when a completed attempt exceeds 5000 ms.

#### Scenario: Budget exhausted before the call

- **WHEN** less than the minimum remaining budget is left before the add-comment call
- **THEN** the call is not started and the attempt is logged as `FAILED` with reason `deadline exceeded`

#### Scenario: Slow call is aborted

- **WHEN** the add-comment call runs longer than the remaining budget
- **THEN** the gateway aborts it and the attempt is logged as `FAILED`

#### Scenario: Slow but successful attempt

- **WHEN** a mirrored comment succeeds after more than 5000 ms
- **THEN** a warning is logged and the success row records the measured latency

### Requirement: Do not block comment creation

The comment-create request SHALL NOT call Jira. It SHALL commit the comment and its outbox row together and wake the outbox worker after the commit. A Jira failure SHALL NOT fail or roll back the local comment.

#### Scenario: Slow Jira does not delay comment creation

- **WHEN** Jira takes longer to respond than the comment-create request
- **THEN** the local comment is created before the Jira mirror finishes

#### Scenario: Mirroring failure does not fail creation

- **WHEN** Jira is unreachable
- **THEN** the local comment remains created and its outbox row stays `PENDING`

### Requirement: Retry comment mirrors without duplicates

The system SHALL retry a transiently failed `ADD_COMMENT` row with the outbox backoff and retry window and SHALL NOT create a second Jira comment for one BoardSync comment. Before posting on a retried attempt (`attempts > 0`) the handler SHALL read the issue's newest comments; a comment whose plain text equals the body it would post and whose id is not already recorded as `jiraCommentId` for another comment SHALL be taken as the earlier attempt's result. Comment rows SHALL NOT be coalesced, superseded or merged; each comment is posted in the order it was created, after the earlier outbox rows of its card.

#### Scenario: Jira outage does not lose a comment

- **WHEN** a user comments on a linked card while Jira is unreachable and Jira comes back within the retry window
- **THEN** the row stays `PENDING` during the outage and the comment is posted exactly once after recovery

#### Scenario: Earlier attempt landed

- **WHEN** an attempt timed out after Jira stored the comment and the row is retried
- **THEN** no second add-comment call is made, the comment is marked synced and the attempt is logged `SUCCESS` with `outcome: 'already-posted'`

#### Scenario: Identical earlier comment is not mistaken

- **WHEN** the same author posted the same text before and that Jira comment is recorded for the earlier BoardSync comment
- **THEN** the retry posts a new Jira comment

#### Scenario: Two comments while Jira is down

- **WHEN** two comments are created on one card during an outage
- **THEN** two rows are queued and both comments are posted, in creation order

### Requirement: Dead-letter comment mirrors visibly

A dead-lettered `ADD_COMMENT` row SHALL notify every board Admin and the comment author when the author is not an Admin with `jira.sync.failed`, and SHALL be listed and requeueable through the Admin outbox API like a transition.

#### Scenario: Permanent failure notifies

- **WHEN** Jira answers 404 for the comment's issue
- **THEN** the row becomes `DEAD` and the Admins and the author receive one `jira.sync.failed` notification each
