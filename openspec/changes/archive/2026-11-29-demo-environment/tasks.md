# Tasks

## 1. Demo stack

- [x] 1.1 Add `docker-compose.demo.yml` (reset fixed names, `:demo` images) and verify with `docker compose ... config` that no `boardsync-full` name remains
- [x] 1.2 Add `scripts/demo-up.sh` and the `demo` / `demo:down` package scripts

## 2. Seed

- [x] 2.1 Add `scripts/demo-seed.mjs` (API seed + SQL for Jira keys) and run it twice against the demo stack (second run is a no-op)

## 3. Runbooks and release

- [x] 3.1 Write `docs/runbooks/demo.md` and record a rehearsal (timings)
- [x] 3.2 Repeat the restore drill on the demo project and record it in `docs/runbooks/db-restore.md`
- [x] 3.3 Add `CHANGELOG.md`, `docs/releases/v1.0.0.md`, bump the version to `1.0.0`
