## ADDED Requirements

### Requirement: Edits never revert concurrent changes
Updating a card (its fields or its assignee), a column or a board SHALL write only the fields of the request, so a move, reorder or other edit that commits while the request runs is kept.

#### Scenario: Card edit during a move
- **WHEN** a card title change is read before, and written after, a move of the same card to another column commits
- **THEN** the card stays in the target column with the new title, and every column keeps positions 0..n-1

#### Scenario: Column rename during a reorder
- **WHEN** a column rename overlaps a reorder of that column
- **THEN** the column keeps the reordered position and the new title

#### Scenario: Two board edits
- **WHEN** one request changes the board title and another the description at the same time
- **THEN** both changes are stored
