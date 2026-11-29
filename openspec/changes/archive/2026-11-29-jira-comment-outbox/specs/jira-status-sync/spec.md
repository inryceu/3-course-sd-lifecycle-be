## MODIFIED Requirements

### Requirement: Use a generic outbox operation registry

The system SHALL dispatch outbox rows through a handler registry keyed by `operation`. It SHALL implement `TRANSITION_ISSUE` (card moves) and `ADD_COMMENT` (comment mirroring), SHALL dead-letter an unknown operation with `handler_missing`, and SHALL allow a new operation to be added without changing the outbox table's columns.

#### Scenario: Transition operation is dispatched

- **WHEN** a `TRANSITION_ISSUE` row is claimed
- **THEN** the status transition handler runs

#### Scenario: Comment operation is dispatched

- **WHEN** an `ADD_COMMENT` row is claimed
- **THEN** the comment mirroring handler runs

#### Scenario: Unknown operation is dead-lettered

- **WHEN** a row names an operation with no registered handler
- **THEN** it becomes `DEAD` with `handler_missing` and is not retried

#### Scenario: A new operation needs only a handler

- **WHEN** a later ticket adds a handler for a new operation
- **THEN** it uses the existing table columns and registry

### Requirement: Allow one pending row per card and operation

The system SHALL enforce at most one `PENDING` `TRANSITION_ISSUE` row per card with a partial unique index. Only `TRANSITION_ISSUE` rows coalesce; rows of any other operation (`ADD_COMMENT`) are each their own intent and SHALL be inserted as new rows.

#### Scenario: Different operations do not coalesce

- **WHEN** a move for a different operation targets the same card
- **THEN** it gets its own row and unique sequence

#### Scenario: Comments never coalesce

- **WHEN** two `ADD_COMMENT` rows are queued for one card while the first is `PENDING`
- **THEN** both rows are `PENDING` with their own payloads and sequences

### Requirement: Recover stale in-progress rows within the recovery target

The system SHALL reclaim an `IN_PROGRESS` row whose `locked_at` is older than 30 seconds on every poll. In one conditional statement it SHALL mark a `TRANSITION_ISSUE` row `SENT`/`superseded` when a later `PENDING` row for the same card and operation exists, otherwise increment `attempts` and either return it to `PENDING` with backoff or dead-letter it when attempts are exhausted. Rows of other operations SHALL never be superseded. A crash after claim SHALL be recovered within 60 seconds with the default timings.

#### Scenario: Crash after claim is recovered

- **WHEN** a worker crashes after setting a row `IN_PROGRESS`
- **THEN** a later poll reclaims it and Jira eventually reaches the target

#### Scenario: A newer pending row supersedes the stale row

- **WHEN** the stale `TRANSITION_ISSUE` row has a later `PENDING` row for the same operation
- **THEN** the stale row becomes `SENT`/`superseded` and the later row is not blocked

#### Scenario: A failed comment row is not superseded

- **WHEN** an `ADD_COMMENT` row fails while a later `ADD_COMMENT` row of the same card is `PENDING`
- **THEN** the failed row returns to `PENDING` and both comments are still sent

#### Scenario: A stale row exhausts its attempts

- **WHEN** reclaiming would make the attempt count reach the attempts cap or the row is past its retry window
- **THEN** the row becomes `DEAD` with `attempts_exhausted`

#### Scenario: Recovery stays under 60 seconds

- **WHEN** a crash happens and Jira is healthy
- **THEN** the row is reclaimed and processed within 30s stale + 5s poll + 5s handler = 40s, leaving 20s of the 60s target

### Requirement: Requeue a dead outbox row

The system SHALL provide `POST /jira/sync/outbox/{outboxId}/requeue` restricted to board Admins. It SHALL answer 404 for an unknown row, 403 for a non-Admin, and 409 when the row is not `DEAD` or an earlier non-`SENT` row blocks it. An eligible row SHALL become `PENDING` with attempts reset, its error cleared and its lock released. For `TRANSITION_ISSUE`, a later `PENDING` same-operation row SHALL be merged into it and marked `SENT`/`superseded`; rows of other operations SHALL NOT be merged. Requeue SHALL NOT call Jira or expose secrets.

#### Scenario: Single requeue resets the row

- **WHEN** an Admin requeues an unblocked `DEAD` row
- **THEN** its attempts are reset, its error is cleared and it becomes `PENDING`

#### Scenario: Single requeue rejects an invalid row

- **WHEN** the row is not `DEAD` or an earlier non-`SENT` row blocks it
- **THEN** the response is 409 and the row is unchanged

#### Scenario: Unknown row is not found

- **WHEN** the outbox id does not exist
- **THEN** the response is 404

#### Scenario: Non-admin requeue is forbidden

- **WHEN** a board Member calls the single requeue
- **THEN** the response is 403

#### Scenario: Later pending row is merged

- **WHEN** a later `PENDING` `TRANSITION_ISSUE` row for the same card exists
- **THEN** its payload is merged into the requeued row and the later row is `SENT`/`superseded`

#### Scenario: Later comment is not merged

- **WHEN** a dead `ADD_COMMENT` row is requeued while a later `ADD_COMMENT` row of the same card is `PENDING`
- **THEN** both rows stay `PENDING` with their own payloads

### Requirement: Notify dead-letter recipients

When a `TRANSITION_ISSUE` or `ADD_COMMENT` row becomes terminal `DEAD`, the system SHALL notify every board Admin and the row's actor (the latest mover after any coalescing, or the comment author) when that actor is not an Admin, with type `jira.sync.failed`. It SHALL deduplicate recipients so each unique user receives at most one notification for that dead row. `notifyUser` SHALL treat an actor who has left the board as a no-op and SHALL NOT fail the handler.

#### Scenario: Admins and mover are notified

- **WHEN** a non-Admin moves a card and its transition dead-letters
- **THEN** every board Admin and the mover receive one `jira.sync.failed` notification each

#### Scenario: Comment author is notified

- **WHEN** a non-Admin's comment mirror dead-letters
- **THEN** every board Admin and the author receive one `jira.sync.failed` notification each with operation `ADD_COMMENT`

#### Scenario: Mover is an Admin

- **WHEN** the mover is a board Admin
- **THEN** the mover receives one admin notification and no duplicate actor notification

#### Scenario: Mover is absent

- **WHEN** the dead row has no `actorId`
- **THEN** only the board Admins are notified

#### Scenario: Mover has left the board

- **WHEN** the latest mover is no longer a board member
- **THEN** `notifyUser` is a no-op and the dead-letter handling does not fail

## ADDED Requirements

### Requirement: Pass Jira's Retry-After to the outbox

When the gateway gives up on a 429 and throws its rate-limit error, an outbox handler SHALL return a retryable `rate_limited` failure whose delay is the `Retry-After` value in milliseconds (the worker clamps it into the backoff bounds). Without a `Retry-After` value the normal backoff SHALL apply.

#### Scenario: Gateway rate limit with Retry-After

- **WHEN** the gateway throws its rate-limit error with `Retry-After: 30`
- **THEN** the attempt fails with `rate_limited`, retryable, and `delayMs` 30000

#### Scenario: Gateway rate limit without Retry-After

- **WHEN** the gateway throws its rate-limit error without a `Retry-After` value
- **THEN** the attempt fails with `rate_limited`, retryable, and no `delayMs`
