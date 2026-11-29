## MODIFIED Requirements

### Requirement: Typed domain events
The system SHALL define the events `card.created`, `card.updated`, `card.moved`, `card.commented`, `board.updated`, `notification.created` and `member.removed`, each carrying `boardId`, an optional `actorId`, an `origin` of `user` or `jira`, and the time it occurred. It SHALL also define the server-internal events `board.deleted` (published after a board delete committed) and `card.deleted` (published after a card delete committed, payload `cardId`), which are never delivered to sockets and are not part of the WebSocket contract.

#### Scenario: Event envelope
- **WHEN** a card is moved by a user
- **THEN** the published `card.moved` event contains the board id, the acting user id, origin `user` and a timestamp

#### Scenario: Event from Jira
- **WHEN** a change originates from a Jira webhook
- **THEN** the event carries origin `jira`

#### Scenario: Member removed
- **WHEN** a board admin removes a member from a board
- **THEN** a `member.removed` event is published after the removal is committed, with the board id, the admin as actor and the removed user's id in the payload

#### Scenario: Board deleted
- **WHEN** a board admin deletes a board
- **THEN** a `board.deleted` event is published after the delete is committed and no socket receives it
