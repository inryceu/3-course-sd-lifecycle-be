# Proposal

## Why

The v1.0.0 release audit (`audit-core`, `audit-sec`, `audit-fe`) reproduced data-integrity and access defects in the boards module:

- **C-1**: card update/assign, column update and board update loaded the row and then `save`d the whole entity, so a move, reorder or edit that committed in between was reverted (a card returned to its old column with a duplicate position).
- **C-2**: label attach/detach rewrote the card's whole label list, so concurrent attaches lost one.
- **C-3**: the same stale save wrote `reminder_sent_at = NULL` back over a claim, so the assignee got the reminder twice.
- **C-4**: a removed member stayed assignee and kept getting reminders with card titles of a board they can no longer open.
- **SEC-3**: passwords were limited to 72 characters, but bcrypt uses only 72 bytes, so long Cyrillic passwords were silently truncated.
- **SEC-4**: moving a card into a column of another board answered 400 with that column's card count, revealing the column.
- **SEC-10**: member role change and removal checked the caller's Admin role before the board lock.
- **FE-5**: an invite created no `board.invited` notification, so the invitee never learned about the board.
- **P-1**: a card move sent 16 statements, and JWT verification re-parsed the secret as a public key on every request.

## What Changes

- Card, column and board updates and label attach/detach write only the changed columns (targeted `UPDATE`, `card_labels` insert/delete) and re-read the row; the reminder reset is decided in SQL against the stored deadline/assignee.
- The reminder claim only selects assignees who are members; removing a member clears their assignments in the same transaction and publishes `board.updated` when a card changed.
- Register rejects passwords over 72 UTF-8 bytes with 400.
- Move looks the target column up on the card's board; another board's column answers 404 before any count.
- Role change and removal check the caller's Admin role after locking the board.
- Invite stores a `board.invited` notification (`boardId`, `boardTitle`, `role`, `invitedBy`) and publishes `notification.created` to the invitee.
- Move loads only what it needs and builds its response from the locked row (16 to 12 statements); the JWT strategy uses a secret `KeyObject`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `user-auth`: the password limit is 72 bytes in UTF-8.
- `board-domain`: a cross-board move answers 404.
- `boards-columns`: edits never revert concurrent changes.
- `labels-comments`: concurrent label changes are all kept.
- `deadline-reminders`: only members are reminded; edits do not re-arm a claimed reminder.
- `board-members`: Admin check under the lock, invite notification, removal clears assignments.

## Impact

- Code: `src/modules/boards/application/{cards,columns,boards,labels,members,board-access,deadline-reminders}.service.ts`, `src/modules/auth/presentation/dto/register.dto.ts`, `src/modules/auth/infrastructure/jwt.strategy.ts`.
- API: `docs/api/openapi.yaml` descriptions (register password, move 404, invite notification, removal) and `docs/api/ws-events.md` (`board.invited` payload, `board.updated` after a removal). No schema, path or status-code changes, so the generated frontend types do not change.
- Database: none.
