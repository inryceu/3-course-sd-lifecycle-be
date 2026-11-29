## ADDED Requirements

### Requirement: Board deletion removes the Jira connection

When a board is deleted, the system SHALL delete the board's stored Jira connection (access and refresh tokens), webhook registration, status mappings, issue mappings with their sync logs, sync conflicts, OAuth states and queued outbox rows that are not in progress, in one transaction, without a foreign key across modules (triggered by the internal `board.deleted` event). Before deleting, it SHALL ask Jira to delete the board's registered webhook, best effort; a failure SHALL be logged and SHALL NOT keep the rows, and the board delete SHALL NOT wait for it. Deleting a card SHALL delete its issue mapping, its sync conflicts and its queued outbox rows that are not in progress.

#### Scenario: Connected board deleted

- **WHEN** the Admin deletes a board that has a Jira connection and a registered webhook
- **THEN** the response is 204, the webhook deletion is sent to Jira, and no Jira connection, webhook, mapping, conflict, OAuth state or queued outbox row of the board remains

#### Scenario: Jira refuses the webhook deletion

- **WHEN** the webhook deletion fails
- **THEN** the board's Jira rows are deleted anyway and the failure is logged

#### Scenario: Linked card deleted

- **WHEN** an editor deletes a card linked to a Jira issue
- **THEN** its issue mapping, sync conflicts and queued outbox rows are deleted and the board's connection stays
