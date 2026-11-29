## MODIFIED Requirements

### Requirement: Card movement rule
A card SHALL be movable only to a column of its own board. A column of another board SHALL be answered like an unknown column (404), before the position is validated, so the answer reveals nothing about that column.

#### Scenario: Cross-board move
- **WHEN** a card is moved to a column of another board, at any position
- **THEN** the response is 404 and the card is unchanged

#### Scenario: Move within the board
- **WHEN** a card is moved to another column of its board
- **THEN** its column and position are updated
