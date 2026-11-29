# BoardSync - Backend

[![CI (dev)](https://github.com/inryceu/3-course-sd-lifecycle-be/actions/workflows/ci.yml/badge.svg?branch=dev)](https://github.com/inryceu/3-course-sd-lifecycle-be/actions/workflows/ci.yml?query=branch%3Adev)
[![CI (main)](https://github.com/inryceu/3-course-sd-lifecycle-be/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/inryceu/3-course-sd-lifecycle-be/actions/workflows/ci.yml?query=branch%3Amain)

> Kanban board service with two-way Jira synchronisation. Backend repository (NestJS + TypeORM + PostgreSQL).

## Concept

BoardSync closes the gap between Jira's issue tracking and a team's day-to-day kanban view. Instead of manually mirroring status changes between two tools, BoardSync keeps a kanban board and its linked Jira project in sync automatically, in both directions.

This repository implements the backend: REST API, a Socket.IO gateway for real-time updates, PostgreSQL persistence through TypeORM and the Jira integration.

## Approach

- **Spec-driven development.** Behaviour changes start as an OpenSpec change (`openspec/changes/<name>`: proposal, design, spec deltas, tasks) and are archived into `openspec/specs/` afterwards. The REST/WebSocket contract is written first: [`docs/api/openapi.yaml`](docs/api/openapi.yaml) and [`docs/api/ws-events.md`](docs/api/ws-events.md).
- **Modular monolith.** Feature modules with a fixed internal layout and automated boundary checks - see [`docs/architecture/module-structure.md`](docs/architecture/module-structure.md).
- **Contract first with the frontend.** The frontend repository generates its API types from the OpenAPI file.

## Project structure

```
src/
├── app.module.ts
├── app.setup.ts
├── main.ts
├── common/           # shared kernel (events, ports, base entity, decorators)
├── config/           # database, validation, env configuration
├── database/         # TypeORM migrations
├── modules/          # feature modules (modular monolith)
│   ├── auth/         # domain, application, infrastructure, presentation
│   ├── boards/       # domain, application, infrastructure, presentation
│   ├── jira-sync/    # domain, application, infrastructure, presentation
│   ├── realtime/     # application, presentation
│   └── health/       # reference module
└── architecture/     # boundary tests
```

## Modules

| Module      | Responsibility                                                                                                                                                              | Status                                                                                                                                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth`      | Registration, login, JWT (≤ 1 h), global guard, `AUTH_FACADE`                                                                                                               | ✅ Implemented (FR-01)                                                                                                                                                                                       |
| `boards`    | Boards, columns (ordering, min 3), cards, board roles, `BOARDS_FACADE`                                                                                                      | ✅ Core implemented (FR-03, FR-04); ✅ Members and roles (FR-10); ✅ Labels and comments (FR-08, FR-09); ✅ Deadline reminders and notifications (T-32)                                                      |
| `jira-sync` | OAuth 2.0 (3LO) connect flow, AES-256-GCM token vault, Jira gateway client, issue import                                                                                    | ✅ Connect/status/disconnect (FR-02); ✅ Token vault; ✅ Gateway client (T-23); ✅ Import, status mappings and project picker (FR-05); ✅ Board → Jira status sync (FR-06); ✅ Jira → board webhooks (FR-12) |
| `realtime`  | Socket.IO namespace `/realtime`, board rooms, event delivery                                                                                                                | ✅ Transport (FR-11)                                                                                                                                                                                         |
| `health`    | `GET /api/v1/health` (database readiness), `GET /api/v1/health/alive` (liveness, process only), `GET /api/v1/health/ready` (readiness, database) — public, not rate limited | ✅ Implemented                                                                                                                                                                                               |

Cross-module rules (public API only, no entity/repository sharing, no cycles) are enforced by `pnpm lint`.

**Module structure** follows Clean Architecture per module (`domain/`, `application/`, `infrastructure/`, `presentation/`) — see [`docs/architecture/module-structure.md`](docs/architecture/module-structure.md).

## Tech stack

TypeScript, NestJS 10, TypeORM 0.3, PostgreSQL 16, Socket.IO, Jest + Supertest, pnpm, Docker / Docker Compose, GitHub Actions.

## Getting started

Requirements: Node.js 22 LTS (see `.nvmrc`, `nvm use`), pnpm 9 (via corepack), Docker (for PostgreSQL).

```bash
pnpm install

# 1. start PostgreSQL (dev database on localhost:5433)
docker compose up -d postgres

# 2. configuration: .env.dev is committed and already valid for local work.
#    Put real secrets (e.g. the Jira client secret) into the git-ignored .env.local.

# 3. apply the migrations
pnpm migration:run

# 4. run with hot reload
pnpm start:dev          # http://localhost:3000/api/v1  (Swagger UI: /api/v1/docs)
```

Useful commands:

| Command                                                  | What it does                                                               |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm lint` / `pnpm lint:fix`                            | ESLint + Prettier + module boundary rules (`lint` never rewrites files)    |
| `pnpm typecheck`                                         | `tsc --noEmit`                                                             |
| `pnpm test` / `pnpm test:cov`                            | unit tests                                                                 |
| `pnpm test:e2e`                                          | integration tests against a real PostgreSQL (see below)                    |
| `pnpm build`                                             | compile to `dist/`                                                         |
| `pnpm migration:generate src/database/migrations/<Name>` | generate a migration from entity changes                                   |
| `pnpm migration:run` / `migration:revert`                | apply / revert migrations (ts-node)                                        |
| `pnpm migration:run:prod`                                | apply migrations from the compiled build (`node dist/database/migrate.js`) |
| `pnpm api:validate`                                      | validate `docs/api/openapi.yaml`                                           |

### Integration tests

`pnpm test:e2e` resets the test database (drops everything, applies all migrations) and runs the HTTP and WebSocket tests against it. Defaults: `localhost:5432`, user/password `postgres`, database `boardsync_test` (what CI uses). Override with `DATABASE_HOST`, `DATABASE_PORT`, ... , e.g.:

```bash
docker run -d --name bs-test-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=boardsync_test -p 5434:5432 postgres:16-alpine
DATABASE_HOST=127.0.0.1 DATABASE_PORT=5434 pnpm test:e2e
```

### API tests (Postman/Newman)

`test/postman/` holds a Postman collection (`boardsync.postman_collection.json`) and two environments (`local` = http://localhost:8090/api/v1, `ci` = http://localhost:8080/api/v1). It walks the main flows (register, login, me; a board with three default columns; columns and cards; inviting a member and the Viewer restrictions; 401/403/404/400 cases) and asserts the status code and the OpenAPI schema of every response.

The schemas are not copied into the collection: `scripts/run-api-tests.mjs` builds them from `docs/api/openapi.yaml` on each run, so a contract change cannot leave the tests stale. Run the collection through the script, not by importing it into the Postman app.

```bash
# with the full stack up (next section)
pnpm test:api                  # local environment, :8090
pnpm test:api -- --env ci      # ci environment, :8080
API_BASE_URL=http://host:port/api/v1 pnpm test:api   # any other URL
```

The console shows the CLI report; the JUnit file is written to `test-results/api-tests.xml`. A run registers 3 users with unique e-mails and deletes its board. The production limit is 5 registrations per 5 minutes per client, so a second run inside that window gets 429: start the stack with `RATE_LIMIT_REGISTER=1000` for repeated runs. CI does this in `.github/workflows/api-tests.yml`.

## Dependencies

- **pnpm only** (`packageManager` in `package.json`, enabled through corepack). Never run `npm install` or `yarn`; commit only `pnpm-lock.yaml`. CI and Docker use `pnpm install --frozen-lockfile`.
- **Node 22 LTS**: `.nvmrc` is the single source (`nvm use`); `engines` is `>=22 <23`, CI reads `.nvmrc` and the Dockerfile uses `node:22-alpine`. Moving to another Node major means changing all of them in one PR.
- **Dependabot** (`.github/dependabot.yml`) opens monthly PRs: minor/patch updates grouped into production and development PRs, major versions ignored (upgrade them deliberately), Docker `node` majors ignored. Review them like any PR; nothing is auto-merged.
- **Audit policy**: the `Dependency Audit` job runs `pnpm audit --prod --audit-level=high` (production dependencies: no high or critical) and `pnpm audit --audit-level=critical` (dev tooling) on every push/PR and weekly; it is a required check. Every remaining advisory has a decision in `EXCEPTIONS.md`, re-reviewed on the date listed there.
- **Unused dependencies**: `pnpm deps:check` (depcheck, config in `.depcheckrc`).

## Run the whole system (database + backend + frontend)

With this repository and `3-course-sd-lifecycle-fe` checked out side by side:

```bash
cp .env.full.example .env.full     # fill in the secrets; it is git-ignored
docker compose --env-file .env.full -f docker-compose.full.yml up --build
```

| What                                                                             | URL                               |
| -------------------------------------------------------------------------------- | --------------------------------- |
| Web UI                                                                           | http://localhost:8080             |
| REST API (through the frontend proxy)                                            | http://localhost:8080/api/v1      |
| WebSocket (Socket.IO, path `/socket.io/`, namespace `/realtime`)                 | http://localhost:8080             |
| Swagger UI (not served with `NODE_ENV=production` unless `SWAGGER_ENABLED=true`) | http://localhost:8080/api/v1/docs |
| Backend directly (debugging)                                                     | http://127.0.0.1:3000/api/v1      |

To check the whole stack in one go (build, wait for every healthcheck, migrations, REST and WebSocket through the web port), run `./scripts/full-stack-smoke.sh` (add `--down` to stop it and delete the data afterwards).

Startup order is gated by health checks (postgres -> backend with migrations applied -> frontend); data lives in the named volume `boardsync-postgres-full-data`. Stop with `docker compose -f docker-compose.full.yml down` (add `-v` to delete the data). Rationale: [`docs/adr/0001-full-stack-compose.md`](docs/adr/0001-full-stack-compose.md).

The per-environment compose files remain: `docker-compose.yml` (development, hot reload) and `docker-compose.prod.yml` (production-like).

### Demo environment with seed data

```bash
pnpm demo          # build, start and seed Compose project boardsync-demo -> http://localhost:8095
pnpm demo:down     # remove it with its data
```

Runs `docker-compose.full.yml` plus the `docker-compose.demo.yml` overlay under its own project name, ports (8095 web, 3015 backend), volumes and `:demo` images, so it can run next to a full stack. Uses the throwaway values of `.env.full.example`; no Jira site is connected. Sign in as `olena.owner@example.com` / `demo-password-2026`. Users, seed data, demo script and rehearsal record: [`docs/runbooks/demo.md`](docs/runbooks/demo.md).

### Production-like profile (TLS)

`docker-compose.prod.yml` runs postgres, the backend and an nginx reverse proxy that terminates TLS (1.2 and 1.3 only), redirects HTTP to HTTPS and proxies REST and Socket.IO (`wss://`). Only nginx publishes ports; the backend and the database are reachable inside the compose network only (`docker compose -f docker-compose.prod.yml exec postgres psql -U boardsync boardsync_prod` for the database). The backend applies the migrations before it starts listening.

```bash
./nginx/generate-self-signed-cert.sh                 # self-signed cert into ssl/ (local use only; production needs a real one)
mkdir -p secrets && printf '%s' "$DATABASE_PASSWORD" > secrets/db_password.txt   # must equal DATABASE_PASSWORD
export FRONTEND_URL=https://localhost DATABASE_PASSWORD=... JWT_SECRET=... \
       JIRA_CLIENT_ID=... JIRA_CLIENT_SECRET=... JIRA_REDIRECT_URI=https://localhost/jira/callback \
       JIRA_WEBHOOK_URL=https://localhost/api/v1/jira/webhook TOKEN_ENCRYPTION_KEY=... WEBHOOK_SECRET=...
docker compose -f docker-compose.prod.yml up -d --wait
```

`ssl/` and `secrets/` are git-ignored. Every variable in `.env.prod` is a `${...}` placeholder read from the environment; with `NODE_ENV=production` the app refuses to start unless `FRONTEND_URL`, `JIRA_REDIRECT_URI` and `JIRA_WEBHOOK_URL` are `https://` URLs. Set `HTTP_PORT` / `HTTPS_PORT` to move nginx off 80/443.

| What                                                  | URL                                                       |
| ----------------------------------------------------- | --------------------------------------------------------- |
| REST API                                              | https://localhost/api/v1 (HTTP on port 80 redirects here) |
| Socket.IO (path `/socket.io/`, namespace `/realtime`) | wss://localhost                                           |
| Liveness                                              | https://localhost/api/v1/health/alive                     |
| Readiness                                             | https://localhost/api/v1/health/ready                     |

The self-signed certificate makes browsers and curl complain (`curl -k`). Stop with `docker compose -f docker-compose.prod.yml down` (`-v` deletes the data). What was verified, with the commands: [`docs/tls-verification.md`](docs/tls-verification.md).

### Database backup and restore

Every stack has a `backup` service: `pg_dump -Fc` daily at 03:00 Europe/Kyiv into a named volume, 7-day retention, healthcheck on the last success. Manual run: `docker compose exec backup db-backup.sh`; restore: `docker compose exec backup db-restore.sh --yes`. Commands per stack and failure handling: [`docs/runbooks/db-restore.md`](docs/runbooks/db-restore.md).

## Diagrams & verification

- **PlantUML sources:** `docs/declarative/` (component, class, sequence, state)
- **Rendered PNGs:** `docs/image/`
- **Verification records:** [`docs/verification/`](docs/verification/)
- **Jira sandbox setup:** [`docs/jira-sandbox.md`](docs/jira-sandbox.md)
- **Process & Definition of Done:** [`docs/process.md`](docs/process.md)
- **ADR (full-stack compose rationale):** [`docs/adr/0001-full-stack-compose.md`](docs/adr/0001-full-stack-compose.md)

## Environment variables

Every variable is validated at startup (`src/config/validation.schema.ts`); the app refuses to start when one is missing or invalid. [`.env.example`](.env.example) documents all of them with sample values. Committed `.env.dev` holds development placeholders only, `.env.prod` holds `${...}` placeholders; real secrets come from the git-ignored `.env.local` or the process environment.

| Variable                                                                                    | Required             | Meaning                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                                  | yes                  | `development`, `production` or `test`                                                                                                                                                        |
| `PORT`, `API_PREFIX`, `FRONTEND_URL`                                                        | `FRONTEND_URL`       | HTTP port (default 3000), route prefix (default `api/v1`), allowed CORS/WebSocket origin                                                                                                     |
| `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_USERNAME`, `DATABASE_PASSWORD`, `DATABASE_NAME` | yes                  | PostgreSQL connection                                                                                                                                                                        |
| `JWT_SECRET`                                                                                | yes                  | HS256 secret, at least 32 characters                                                                                                                                                         |
| `JWT_EXPIRES_IN`                                                                            | no (`1h`)            | access-token lifetime, **at most 1 h**                                                                                                                                                       |
| `BCRYPT_ROUNDS`                                                                             | no (`10`)            | bcrypt cost, 10-15                                                                                                                                                                           |
| `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET`                                                      | yes                  | Atlassian OAuth 2.0 (3LO) app                                                                                                                                                                |
| `JIRA_REDIRECT_URI`                                                                         | yes                  | callback URL registered in the app; points at the **frontend** route `/jira/callback`; `https` in production                                                                                 |
| `JIRA_SCOPES`                                                                               | no                   | default `read:jira-work,write:jira-work,read:jira-user,offline_access`                                                                                                                       |
| `JIRA_AUTH_BASE_URL`, `JIRA_API_BASE_URL`                                                   | no                   | Atlassian endpoints (override for tests; `https` in production)                                                                                                                              |
| `TOKEN_ENCRYPTION_KEY`                                                                      | yes                  | 64 hex characters (32 bytes) for AES-256-GCM                                                                                                                                                 |
| `WEBHOOK_SECRET`                                                                            | yes                  | at least 32 characters                                                                                                                                                                       |
| `OUTBOX_MAX_AGE_HOURS`                                                                      | no (`24`)            | a queued Jira move that keeps failing this long is dead-lettered (Admins notified; `POST /jira/sync/outbox/requeue-dead` re-queues them)                                                     |
| `OUTBOX_BASE_DELAY_MS`, `OUTBOX_MAX_DELAY_MS`                                               | no (`1000`, `45000`) | retry backoff: exponential with full jitter, floor and cap; the cap is also the longest wait after Jira is back, so it must stay below the 1-minute drain target (45 s + 5 s poll + attempt) |
| `OUTBOX_MAX_ATTEMPTS`                                                                       | no (`10000`)         | safety cap on attempts per row (the age limit normally comes first)                                                                                                                          |
| `OUTBOX_POLL_INTERVAL_SECONDS`, `OUTBOX_BATCH_SIZE`, `OUTBOX_CONCURRENCY`                   | no (`5`, `20`, `5`)  | outbox worker poll period (`0` = off), rows claimed per round, parallel sends                                                                                                                |
| `OUTBOX_LOCK_STALE_MS`, `OUTBOX_SENT_RETENTION_DAYS`                                        | no (`30000`, `7`)    | a claim older than this is reclaimed; how long `SENT` rows are kept                                                                                                                          |
| `SYNC_LOG_RETENTION_DAYS`                                                                   | no (`30`)            | days a Jira sync log row is kept; older rows are purged by the 6-hourly webhook sweep                                                                                                        |

## API documentation and user guide

- **Contract:** [`docs/api/openapi.yaml`](docs/api/openapi.yaml) (operations marked `x-implemented-in: T-<n>` are planned) and [`docs/api/ws-events.md`](docs/api/ws-events.md).
- **Generate frontend types:** in the frontend repository run `pnpm api:sync && pnpm api:generate` (copies this spec and regenerates `src/api/api.generated.ts`; running it twice gives identical output).
- **Authentication:** `POST /api/v1/auth/register` or `/login` return `{ accessToken, expiresIn, user }`; send `Authorization: Bearer <accessToken>`. Tokens last at most one hour; there is no refresh endpoint - log in again after a 401.
- **Roles are per board:** `ADMIN` (settings, columns, Jira connection), `MEMBER` (cards), `VIEWER` (read-only). Users who are not members get `404`.
- **Connect Jira (board Admin):** `GET /jira/oauth/start?boardId=` returns an Atlassian authorise URL; Atlassian redirects to the frontend route `/jira/callback?code&state`, which calls `GET /jira/oauth/callback?code&state`. Setting up the Atlassian app, a sandbox site and a webhook tunnel: [`docs/jira-sandbox.md`](docs/jira-sandbox.md).

## Contributing

Branches `KAN-<n>`, Conventional Commits, PR template, code owners and the OpenSpec flow are described in [`CONTRIBUTING.md`](CONTRIBUTING.md). Agents' rules: [`AGENTS.md`](AGENTS.md).

## Team

| Name   | Role                                                |
| ------ | --------------------------------------------------- |
| Pavlo  | PM + Fullstack developer - boards & cards module    |
| Edward | Fullstack developer - Jira integration module       |
| Denys  | Fullstack developer - auth & users module           |
| Kyrylo | Fullstack developer - realtime module, DevOps/CI-CD |

## Related

- Frontend repository: [`3-course-sd-lifecycle-fe`](https://github.com/inryceu/3-course-sd-lifecycle-fe)
- Requirements specification: `Специфікація_вимог.md` (course folder)
