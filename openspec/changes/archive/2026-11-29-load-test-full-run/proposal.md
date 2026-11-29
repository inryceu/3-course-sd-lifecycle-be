# Proposal

## Why

The Lab 6 test report (T-61) needs the full k6 run that T-53 left open (task 3.2 of `2026-11-29-k6-load-test`). At 500 VUs the mixed scenario sends about 300 requests/s and 25 logins/s. Every VU is one rate-limit client, so the team stack's raised limits (10 000/min, 1 000 logins per 5 min) answer 429 within a minute and the run would measure the limiter. Real users come from different addresses.

## What Changes

- `test/load/lib.js`: optional `SPREAD_CLIENTS=1` sends `X-Forwarded-For: 10.0.<hi>.<lo>` (from the VU number) so each VU is its own client when k6 talks to the backend directly (one trusted hop, `TRUST_PROXY=1`). Default off; nothing else changes.
- `docs/testing/load-test.md`: the option, and the full-run results (500 VUs, 250 VUs, 500 sockets for 5 min, per-endpoint p95, machine, `docker stats`), with the conformance conclusion.

## Capabilities

### New Capabilities

- None

### Modified Capabilities

- `load-testing`: the rate-limit requirement allows one client per VU instead of raising the limits above the whole run's rate.

## Impact

- `test/load/lib.js`, `docs/testing/load-test.md`; no application code.
