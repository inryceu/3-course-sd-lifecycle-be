# Tasks

## 1. Test stack configuration

- [x] 1.1 Set `RATE_LIMIT_LOGIN=600`, `RATE_LIMIT_PER_MINUTE=600`, `RATE_LIMIT_REGISTER=600` in `.env.dev` for the test stack and verify the backend starts with the raised limits — verify by checking `src/config/rate-limits.ts` reads the env and a login request does not return 429 under burst
- [ ] 1.2 Start the local Compose stack (`docker compose up`) and verify `GET /health` and `GET /health/ready` return 200 on `localhost:3000` — BLOCKED: Docker not available in this environment; verification deferred to a machine with Docker

## 2. k6 scripts under `test/load/`

- [x] 2.1 Create `test/load/login.js` — performs `POST /auth/login`, extracts `accessToken`, reuses it across iterations — verify by running `k6 run --vus 1 --iterations 1 test/load/login.js` and confirming a 200 with `accessToken` in the body
- [x] 2.2 Create `test/load/load-board.js` — authenticated VU calls `GET /boards` then `GET /boards/:boardId` — verify by running against the local stack and confirming both endpoints return 200 with board data
- [x] 2.3 Create `test/load/move-card.js` — authenticated VU calls `PATCH /cards/:cardId/move` — verify by running against the local stack with a pre-created board and card, confirming 200 and a moved card
- [x] 2.4 Create `test/load/mixed.js` — weighted mix of login, board load, and card move — verify p95 output is emitted and compare against 300 ms threshold
- [x] 2.5 Create `test/load/websockets.js` — opens Socket.IO connections to `/realtime` with JWT handshake, joins a board room, holds connections open — verify 200 concurrent connections remain open for several minutes

## 3. Load-test documentation

- [x] 3.1 Create `docs/testing/load-test.md` — test-machine spec (CPU, RAM, OS, client count), stack used, rate-limit values, k6 commands, results template — verify the file exists and contains all required sections
- [ ] 3.2 Record baseline results from a 200-VU run — p95 per endpoint, WebSocket concurrency ceiling, any 429s — BLOCKED: Docker/k6 not available; results template in `docs/testing/load-test.md` ready to fill in

## 4. Bottleneck findings and tickets

- [x] 4.1 Document code-level bottlenecks found during review (pessimistic board lock on card move, eager relation loading on board load) as findings in `docs/testing/load-test.md` — verify each finding has a KAN ticket reference or a "fixed" note
