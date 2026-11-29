# Tasks

## 1. Configuration

- [x] 1.1 Reject a repeated-block `TOKEN_ENCRYPTION_KEY` and a placeholder `WEBHOOK_SECRET` when `NODE_ENV=production` — `src/config/validation.schema.spec.ts`
- [x] 1.2 `SWAGGER_ENABLED` (default: off in production) — `src/config/configuration.spec.ts`; the production image returns 404 on `/api/v1/docs`

## 2. Realtime

- [x] 2.1 Close the socket with `auth.expired` when the token's `exp` passes, cancel on disconnect — `src/modules/realtime/realtime.spec.ts` (fake timers)
- [x] 2.2 Document `auth.expired` in `docs/api/ws-events.md`

## 3. Contract

- [x] 3.1 Remove `POST /jira/mappings` and `CreateJiraMappingRequest` — `test/contract-routes.e2e-spec.ts`

## 4. Token vault

- [x] 4.1 Pin `authTagLength: 16` — `aes-gcm-token-cipher.spec.ts` (truncated tag rejected)

## 5. Delivery

- [x] 5.1 Remove `init-db`; Postgres of both composes starts on an empty volume (CI step in Docker Build)
- [x] 5.2 Runtime-only dependencies in the production image (CI step); migrations and readiness verified with the built image
- [x] 5.3 Production dependencies have no high advisory; gate `pnpm audit --prod --audit-level=high`; `EXCEPTIONS.md` regenerated
