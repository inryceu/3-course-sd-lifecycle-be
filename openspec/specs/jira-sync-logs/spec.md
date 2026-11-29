# jira-sync-logs Specification

## Purpose
Lets a board Admin read the Jira synchronisation log of a board (FR-06). Replaying a log row is not offered: status moves are retried by the outbox, comments are attempted once.

## Requirements

### Requirement: Admin sync log list
The system SHALL let a board Admin list the board's sync log rows with `GET /jira/sync-logs?boardId=`, newest first, optionally filtered by `status` (`SUCCESS`, `FAILED`, `CONFLICT`), with keyset paging (`limit` 1 to 100, default 50, and the `cursor` returned as `nextCursor`). A cursor that is not a log row of the board (unknown, purged or of another board) SHALL answer 400. The system SHALL NOT offer an operation that replays a log row.

#### Scenario: Paging
- **WHEN** an Admin requests pages of two rows from a board with five rows
- **THEN** the pages hold the rows newest first without overlap and the last page has `nextCursor` null

#### Scenario: Status filter
- **WHEN** an Admin passes `status=FAILED`
- **THEN** only FAILED rows of that board are returned

#### Scenario: Not an Admin
- **WHEN** a member or a user outside the board calls the list
- **THEN** the response is 403

#### Scenario: Invalid query
- **WHEN** the status, limit or cursor is malformed
- **THEN** the response is 400

#### Scenario: Stale cursor
- **WHEN** the cursor is a well-formed id that is not a log row of the board
- **THEN** the response is 400

#### Scenario: Another board
- **WHEN** an Admin lists a board whose rows belong to other boards
- **THEN** none of those rows is returned

### Requirement: Sync log index and retention
`sync_logs` SHALL have the index `(mapping_id, "createdAt" DESC, id DESC)`, created by a migration. The 6-hourly webhook sweep SHALL delete sync log rows older than `SYNC_LOG_RETENTION_DAYS` days (integer >= 1, default 30, validated at startup).

#### Scenario: Old rows purged
- **WHEN** the sweep runs with the default retention
- **THEN** a row created 31 days ago is deleted and a row created 29 days ago is kept

#### Scenario: Invalid retention
- **WHEN** `SYNC_LOG_RETENTION_DAYS` is 0, negative or not an integer
- **THEN** startup fails validation
