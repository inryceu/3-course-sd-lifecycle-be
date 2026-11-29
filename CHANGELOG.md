# Changelog

All notable changes to the BoardSync backend. Versions follow [Semantic Versioning](https://semver.org/); the format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.0.0] - final release (tagged by the PM after the last merge to `main`)

Release notes: [`docs/releases/v1.0.0.md`](docs/releases/v1.0.0.md).

### Added

- Sprint 8: one-command demo environment with seed data (`pnpm demo`, KAN-71), daily PostgreSQL backups and scripted restore (KAN-53), Jira error-path component tests (KAN-60, KAN-61), k6 load test and WebSocket soak (KAN-64).
- Sprint 7: durable Jira sync outbox with backoff, dead letter and requeue (KAN-46), Jira sync logs and reconnect hint (KAN-59), coverage gates per module (KAN-66), Newman API tests (KAN-67), dependency management on Node 22 LTS with Dependabot and an audit gate (KAN-52), members spec (KAN-49), production-like TLS Compose profile with health probes (KAN-50).
- Sprint 6: realtime events (KAN-38), Jira comment mirroring (KAN-44), sync conflict detection and resolution (KAN-45), security hardening with rate limits and CSP (KAN-47), CI gates (KAN-51), OpenAPI validation of every e2e response (KAN-57), e2e suites (KAN-58).
- Sprint 5: Jira inbound webhooks, outbound status sync, labels and comments, deadline reminders, realtime membership heartbeat (KAN-31, KAN-36, KAN-37, KAN-40, KAN-41, KAN-43).
- Sprints 3-4: Jira client, issue import, boards, members and cards API (KAN-29, KAN-30, KAN-34, KAN-35 and KAN-21..25).
- Sprints 1-2: git workflow, module conventions, typed config, migrations, API contract, auth, event bus, boards entities, full-stack Compose, Jira sandbox, token vault, OAuth (KAN-3..KAN-14).
