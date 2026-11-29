## MODIFIED Requirements

### Requirement: Rate limits raised for test stack

Rate-limit environment variables SHALL be raised on the test stack above the request rate of each rate-limit client in the run (values documented in `docs/testing/load-test.md`). By default every k6 VU shares one client; with `SPREAD_CLIENTS=1` each VU is its own client, which applies only when k6 reaches the backend directly. Production defaults stay untouched.

#### Scenario: A throttled response fails the run

- **WHEN** any request of a k6 run receives 429
- **THEN** the `rate_limited` counter is non-zero and the run exits non-zero, so the rate limiter is never mistaken for application capacity

#### Scenario: One rate-limit client per VU

- **WHEN** a REST script runs with `SPREAD_CLIENTS=1` against the backend with `TRUST_PROXY=1`
- **THEN** every request of a VU carries an `X-Forwarded-For` address derived from the VU number, so the rate limiter counts each VU as a separate client
