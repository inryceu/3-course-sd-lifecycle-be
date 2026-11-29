## 1. Tests first (red)

- [x] 1.1 e2e `test/boards-concurrency.e2e-spec.ts`: C-1 (card PATCH, assignee PUT, column PATCH and board PATCH racing a move, reorder or edit), C-2, C-3, C-4 (removal and the reminder filter), SEC-3, SEC-4, SEC-10, FE-5 and the P-1 statement budget; all 13 fail on `dev`

## 2. Implementation

- [x] 2.1 Targeted writes in `CardsService.update/assign`, `ColumnsService.update`, `BoardsService.update`; `card_labels` insert/delete in `LabelsService`
- [x] 2.2 Reminder reset by a SQL `CASE` on the stored deadline/assignee; reminder claim filtered by membership
- [x] 2.3 `MembersService`: Admin check under the board lock; removal clears assignments (+ `board.updated`); invite stores `board.invited`
- [x] 2.4 `RegisterDto` UTF-8 byte limit; move target column scoped to the board
- [x] 2.5 Move: card ref only, labels in one query, response from the locked row + `RETURNING`; JWT secret `KeyObject`
- [x] 2.6 OpenAPI descriptions and `docs/api/ws-events.md`

## 3. Verify

- [x] 3.1 typecheck, lint, `pnpm test:cov`, `pnpm test:e2e` (own Postgres), `pnpm api:validate`, `openspec validate --specs --strict`
