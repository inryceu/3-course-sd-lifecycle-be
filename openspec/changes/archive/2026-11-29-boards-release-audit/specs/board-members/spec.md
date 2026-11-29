## MODIFIED Requirements

### Requirement: A board always keeps an Admin
Demoting or removing an Admin SHALL fail with 409 when it would leave the board without an Admin, also when several such requests arrive at the same time.

#### Scenario: Sole Admin
- **WHEN** the only Admin demotes or removes themselves
- **THEN** the response is 409 and nothing changes

#### Scenario: Two Admins demote each other concurrently
- **WHEN** Admins X and Y send demotions of each other at the same time
- **THEN** one succeeds, the other answers 403 because its sender is no longer an Admin when it takes the board lock, and the board keeps one Admin

## ADDED Requirements

### Requirement: Admin check under the board lock
Changing a role and removing a member SHALL check the caller's Admin role after locking the board, so an Admin demoted by a concurrent request cannot finish the change.

#### Scenario: Demoted while removing
- **WHEN** Admin X starts removing member M and Admin Y demotes X to Member before X's removal takes the lock
- **THEN** X's removal answers 403 and M stays a member

### Requirement: Invite notification
Inviting a user SHALL store a `board.invited` notification for the invitee with `boardId`, `boardTitle`, `role` and `invitedBy`, and SHALL publish `notification.created` to the invitee's personal room.

#### Scenario: Invitee is notified
- **WHEN** the Admin invites Bob as `VIEWER`
- **THEN** Bob has one unread `board.invited` notification for the board with role `VIEWER`

### Requirement: Removal clears assignments
Removing a member SHALL clear that user's card assignments on the board in the same transaction, and SHALL publish `board.updated` when a card lost its assignee.

#### Scenario: Removed assignee
- **WHEN** the Admin removes member M who is assigned to a card due within 24 hours
- **THEN** the card has no assignee and M gets no deadline reminder for it
