# Tasks

## 1. Full load run

- [x] 1.1 `SPREAD_CLIENTS` in `test/load/lib.js` — verified: a 10-VU smoke run with the option passes; `X-RateLimit-Remaining` shows a separate key per forwarded address on the backend port and one key through nginx
- [x] 1.2 Full run: `mixed.js` at 500 VUs (default 1 min ramp, 3 min hold), repeated once with per-endpoint thresholds, plus 250 VUs; `websockets.js` with 500 sockets held 5 min through nginx
- [x] 1.3 Results, machine and conclusion recorded in `docs/testing/load-test.md` (closes task 3.2 of `2026-11-29-k6-load-test`)
