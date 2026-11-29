## ADDED Requirements

### Requirement: Only members are reminded
The scheduler SHALL remind an assignee only while they are a member of the card's board, and an edit of a card SHALL clear `reminderSentAt` only when the stored deadline or assignee actually changes.

#### Scenario: Assignee no longer a member
- **WHEN** a card due within 24 hours is assigned to a user who is not a member of its board
- **THEN** the run creates no notification for that user

#### Scenario: Edit during a reminder run
- **WHEN** a title change of a card overlaps the run that reminds its assignee
- **THEN** the next run creates no second reminder
