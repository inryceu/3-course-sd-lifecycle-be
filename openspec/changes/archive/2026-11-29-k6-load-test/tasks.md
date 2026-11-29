# Tasks

## 1. Test stack configuration

- [x] 1.1 Document the `RATE_LIMIT_*` overrides for the test stack (not committed to `.env.dev`) and fail every k6 run on any 429 (`rate_limited` counter) — verified by the smoke runs against a stack with raised limits
- [x] 1.2 Run the stack and verify health on the web origin — verified with the full compose stack

## 2. k6 scripts under `test/load/`

- [x] 2.1 `test/load/lib.js` seeds users, boards, columns and cards in `setup()` and holds journeys, ramp and thresholds
- [x] 2.2 `login.js`, `load-board.js`, `move-card.js`, `mixed.js` — each ramps to `VUS` (default 500), checks status and body, thresholds fail the run — verified with 10-VU smoke runs
- [x] 2.3 `test/load/websockets.js` — Socket.IO over k6/ws (engine.io v4, namespace `/realtime`, JWT in the connect packet, `board:join`, ping/pong), holds sockets for `HOLD`, counts room events — verified with a 20-socket 60 s smoke run

## 3. Load-test documentation

- [x] 3.1 `docs/testing/load-test.md` — scripts, variables, thresholds, rate-limit values, smoke and full commands, machine spec of the smoke run
- [ ] 3.2 Record the full 500-VU run and the 500-socket soak in the "Full-run results" table — not done: needs a machine that can host the stack and the load generator

## 4. Bottleneck findings

- [ ] 4.1 `docs/testing/load-test.md` lists candidates (board lock on card move, eager board load, bcrypt login, realtime event loop) as unmeasured hypotheses; tickets are raised for the ones the full run confirms
