## MODIFIED Requirements

### Requirement: Refresh webhooks before expiry
Jira dynamic webhooks expire 30 days after creation or the last refresh. A scheduled job SHALL refresh stored webhooks that expire within 7 days through `PUT /rest/api/3/webhook/refresh`, update the stored expiration, and register webhooks missing for linked boards. Refresh failures SHALL be logged without secrets and retried on the next run. For a stored webhook or connection whose board no longer exists, the job SHALL NOT refresh or register anything and SHALL delete the board's Jira data as on board deletion.

#### Scenario: Near expiry
- **WHEN** a stored webhook expires within 7 days
- **THEN** it is refreshed and the new expiration is stored

#### Scenario: Far from expiry
- **WHEN** a stored webhook expires in more than 7 days
- **THEN** no refresh call is made

#### Scenario: Missing registration
- **WHEN** a connected board has a linked project but no stored webhook
- **THEN** the job registers it

#### Scenario: Board no longer exists
- **WHEN** a stored webhook near expiry belongs to a board that was deleted
- **THEN** no refresh call is made and the board's webhook and connection rows are deleted

### Requirement: Out-of-order deliveries do not regress a card
Each issue mapping SHALL keep the `timestamp` of the last delivery applied to it. The check and update of that timestamp SHALL run in the card move's transaction under the board lock, so of two concurrent deliveries the older one can never be applied after the newer one. A delivery whose timestamp is not newer SHALL be acknowledged with 200 and dropped as stale. When the move fails, the timestamp update SHALL be rolled back with it so Jira's retry is applied.

#### Scenario: Older delivery after a newer one
- **WHEN** a delivery moving the card to Done is applied, and an older delivery moving it to In Progress arrives afterwards
- **THEN** the response is 200 and the card stays in Done with no further event

#### Scenario: Older delivery still in flight
- **WHEN** an older delivery moving the card to In Progress is still being processed while a newer delivery moving it to Done arrives
- **THEN** both are answered 200 and the card ends in Done

#### Scenario: Failed move keeps the delivery retryable
- **WHEN** the move fails after the timestamp was checked
- **THEN** the timestamp is not advanced and the retry of the same delivery moves the card
