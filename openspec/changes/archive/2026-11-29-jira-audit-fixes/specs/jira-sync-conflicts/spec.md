## MODIFIED Requirements

### Requirement: Resolve a conflict

`POST /jira/conflicts/{conflictId}/resolve` with `resolution` SHALL let a board admin resolve an unresolved conflict once. `jira` SHALL read the issue's current Jira status and move the card to its column without writing to Jira; a Jira failure SHALL answer 502 and leave the conflict unresolved. `boardsync` SHALL, in one transaction under the board lock, mark the conflict resolved, queue a `TRANSITION_ISSUE` outbox row to the conflict's BoardSync column (so it keeps the card's order with other queued moves) and move the card back to that column; it SHALL NOT call Jira in the request. When the worker sends that row, a Jira change made before the resolution SHALL NOT win over it; a Jira change made after it SHALL. A failure to send is retried and dead-lettered like any queued move. The answer SHALL be the updated conflict with resolution, resolution time and resolving user. An unknown conflict or a non-member SHALL receive 404, a non-admin 403 and an already resolved conflict 409.

#### Scenario: Keep the Jira version

- **WHEN** an admin resolves a conflict with `jira`
- **THEN** no transition is sent, the card is in the column of Jira's current status and the conflict is resolved with `jira`

#### Scenario: Push the BoardSync version

- **WHEN** an admin resolves a conflict with `boardsync`
- **THEN** the response is 200 without a Jira call, the card is in the BoardSync column, one pending `TRANSITION_ISSUE` row targets that column, and once the worker runs Jira is transitioned to its status

#### Scenario: Jira rejects the push

- **WHEN** the queued transition fails
- **THEN** the conflict stays resolved and the row is retried by the outbox

#### Scenario: Resolved twice

- **WHEN** an admin resolves an already resolved conflict
- **THEN** the response is 409 and nothing is queued
