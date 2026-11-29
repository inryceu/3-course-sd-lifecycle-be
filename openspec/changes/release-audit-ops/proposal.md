# Proposal

## Why

The v1.0.0 release audit (ops and security parts) found behaviour that contradicts the contract or weakens production: a production server accepted the encryption key and webhook secret published in the example env files, realtime sockets outlived the one-hour access token, Swagger UI (with its CSP turned off) was served in production, `POST /jira/mappings` was documented but never implemented, and the AES-GCM tag length was not pinned. Delivery defects travel with the same change: the dev and prod composes could not start Postgres on an empty volume (`init-db`), the production image shipped devDependencies, and production dependencies carried 12 high advisories.

## What Changes

- Production configuration rejects a `TOKEN_ENCRYPTION_KEY` made of one repeated block (the published `0123456789abcdef` x4, all zeros) and a placeholder-looking `WEBHOOK_SECRET`.
- The realtime gateway keeps the verified token's `exp`, sends `auth.expired` and disconnects the socket when it passes.
- Swagger UI is served only when `SWAGGER_ENABLED=true`, or when the variable is unset and `NODE_ENV` is not `production`.
- `POST /jira/mappings` and `CreateJiraMappingRequest` are removed from `docs/api/openapi.yaml`; an e2e test keeps served routes and documented operations equal.
- The token cipher pins `authTagLength: 16`.
- Delivery (no spec delta): `init-db` removed from the dev and prod composes, dev Postgres/pgAdmin bound to 127.0.0.1, production image installs runtime dependencies only, `pnpm.overrides` for body-parser, multer, js-yaml, lodash and qs, audit gate `--prod --audit-level=high`, CI checks for both.

## Capabilities

### Modified Capabilities

- `app-configuration`: production secret checks cover `TOKEN_ENCRYPTION_KEY` and `WEBHOOK_SECRET`.
- `event-bus`: sockets are closed when the access token expires.
- `api-contract`: the contract documents exactly the served operations.
- `security-headers`: Swagger UI is off in production by default.

## Impact

- Contract: `POST /jira/mappings` removed (it always returned 404); the frontend must run `pnpm api:sync && pnpm api:generate`. New WebSocket event `auth.expired` in `docs/api/ws-events.md`.
- Operators: production needs a random `TOKEN_ENCRYPTION_KEY` and a non-placeholder `WEBHOOK_SECRET`; `SWAGGER_ENABLED=true` restores the docs page.
