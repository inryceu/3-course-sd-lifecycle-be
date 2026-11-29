# Database backup and restore runbook

Every Compose stack (dev, full, prod) has a `backup` service. It runs `scripts/db-backup.sh` from cron and holds `scripts/db-restore.sh` for restores. Both scripts are baked into the image built from `docker/backup/Dockerfile` (Postgres 16 client plus `tzdata`; nothing is downloaded at container start).

## How backups work

| | |
|---|---|
| Schedule | daily at **03:00 Europe/Kyiv** (`crond` with `TZ=Europe/Kyiv`; override with `BACKUP_SCHEDULE`, a cron expression, e.g. `BACKUP_SCHEDULE="*/5 * * * *"`) |
| Format | `pg_dump -Fc --no-owner --no-acl` (custom format, restorable with any role, selective restore possible) |
| File | `/backups/boardsync-YYYYmmdd-HHMMSS.dump` in the stack's backup volume |
| Atomic | dumped to a hidden `.tmp` file, checked (`pg_restore --list`, size > 0), then renamed; a failed dump never leaves a `boardsync-*.dump` behind |
| Retention | after a **successful** dump, `boardsync-*.dump` files older than `BACKUP_RETENTION_DAYS` (default 7) days are deleted. A failed run deletes nothing |
| Failure | the script logs `db-backup: FAILED: ...` and exits non-zero (visible in `docker compose logs backup`) |
| Monitoring | on success the script touches `/backups/.last-success`. The container healthcheck fails if that file is older than 26 h, so `docker compose ps` shows `backup` as `unhealthy` after a missed day (the container takes one backup at start, so it is `healthy` a few seconds after `up`; if that first backup fails it turns `unhealthy` after 2 min and `up --wait` fails) |

| Stack | Compose file | Database / user | Password source | Backup volume |
|---|---|---|---|---|
| Dev | `docker-compose.yml` | `boardsync_dev` / `postgres` | `PGPASSWORD=postgres` (env) | `boardsync-postgres-dev-backups` |
| Full | `docker-compose.full.yml` | `boardsync` / `boardsync` | `DATABASE_PASSWORD` from `.env.full` | `boardsync-full-backups` |
| Prod | `docker-compose.prod.yml` | `boardsync_prod` / `boardsync` | Docker secret `db_password`, read by the script at run time (never echoed) | `boardsync-postgres-prod-backups` |

Commands below use `COMPOSE` as a stand-in; pick one per stack (run them from the repository root):

```bash
COMPOSE="docker compose -f docker-compose.yml"                                    # dev
COMPOSE="docker compose --env-file .env.full -f docker-compose.full.yml"          # full
COMPOSE="docker compose -f docker-compose.prod.yml"                               # prod
```

## Start the backup service

```bash
$COMPOSE up -d --build backup      # also starts postgres; part of the normal `up`
$COMPOSE logs backup               # shows "schedule '0 3 * * *' TZ=Europe/Kyiv, retention 7 days"
```

## Run a backup now (manual trigger)

```bash
$COMPOSE exec backup db-backup.sh
$COMPOSE exec backup ls -la /backups
```

Exit code 0 and a `db-backup: ok: /backups/boardsync-...dump` line mean the dump was written and verified.

## Check a backup

```bash
$COMPOSE exec backup sh -c 'pg_restore --list "$(ls -1t /backups/boardsync-*.dump | head -n 1)" | head -30'
$COMPOSE ps backup                 # STATUS: healthy = a backup succeeded in the last 26 h
```

## Restore

`db-restore.sh` **drops and recreates the configured database** (`boardsync_dev` / `boardsync` / `boardsync_prod`), then loads the dump. It refuses to run without `--yes` (or `CONFIRM=yes`). It terminates other connections first (`pg_terminate_backend`, then `DROP DATABASE ... WITH (FORCE)`), restores with `pg_restore --clean --if-exists --no-owner --exit-on-error`, and stops at the first error. It also works when the database does not exist yet (empty volume).

1. Stop the backend so nothing writes or reconnects during the restore (the script would otherwise kick its connections, and the app only reconnects through its pool retries):

   ```bash
   $COMPOSE stop backend            # prod: also `stop nginx` if you want a clean 502 instead of errors
   ```

2. Pick the backup (default is the newest):

   ```bash
   $COMPOSE exec backup ls -1t /backups
   ```

3. Restore:

   ```bash
   $COMPOSE exec backup db-restore.sh --yes                                 # newest dump
   $COMPOSE exec backup db-restore.sh --yes /backups/boardsync-20261129-030000.dump
   ```

   Without `--yes` the script prints `refusing to drop database ...` and exits 1 without touching anything.

4. Verify and restart:

   ```bash
   $COMPOSE exec postgres psql -U <user> -d <database> -c '\dt'            # dev: postgres/boardsync_dev; full: boardsync/boardsync; prod: boardsync/boardsync_prod
   $COMPOSE start backend
   $COMPOSE ps                      # backend should become healthy; /api/v1/health/ready confirms the schema
   ```

   (The `postgres` container accepts the superuser over its local socket without a password.)

### Restore onto a new, empty environment

Bring the stack up (`$COMPOSE up -d postgres backup`), copy the dump into the backup volume (for example `docker cp my.dump <backup-container>:/backups/boardsync-restore.dump`), then run step 3 with that path. The script creates the database if needed.

### Restore from a machine without the stack

```bash
docker run --rm -v <backup-volume>:/backups:ro -v "$PWD:/out" alpine cp /backups/<file>.dump /out/
pg_restore --clean --if-exists --no-owner --exit-on-error -d "<connection string>" <file>.dump
```

## Failure handling

| Symptom | Meaning / action |
|---|---|
| `docker compose ps` shows `backup` unhealthy | no successful backup for more than 26 h; read `$COMPOSE logs backup` for the last `FAILED:` line (wrong password, Postgres down, volume full) and run a manual backup |
| `FAILED: pg_dump ... password authentication failed` | the password changed; for prod update `secrets/db_password.txt`, for dev/full the env value, then recreate the backup service |
| Backup volume full | `boardsync-*.dump` files are retained for `BACKUP_RETENTION_DAYS`; lower it or enlarge the disk |

## Notes

- Backups live in a named Docker volume on the same host as the database. `docker compose down -v` deletes them with the data; copy dumps off the host for real disaster recovery.
- Only `boardsync-*.dump` files are ever deleted by retention. The `.last-success` marker and any other files in the volume are left alone.
- Dates in file names use the container timezone (Europe/Kyiv).

## Verification record

Verified on 2026-11-29 in isolated Compose projects with throwaway credentials (dev with a sentinel table; prod and full with the real backend schema; see the PR for the transcript):

| Check | Result |
|---|---|
| `backup` container starts and `crond` runs, no network access needed at start | pass (dev, full, prod) |
| Manual `db-backup.sh`: `.dump` written, `pg_restore --list` lists the tables, healthcheck passes | pass |
| Cron fires at the configured time in `Europe/Kyiv` | pass |
| Wrong password: non-zero exit, `FAILED:` log line, no new file, aged files kept, healthcheck fails once the marker is older than 26 h | pass |
| Retention: files older than 7 days removed only after a successful run; 6 d 23 h file and other file types kept | pass |
| `db-restore.sh` without `--yes` refuses | pass |
| `db-restore.sh --yes` while another session is open: session terminated, data restored | pass |
| Restore onto a missing database / empty volume | pass |

## Drill log

### 2026-11-29 - final build, demo project (T-60 / KAN-71)

Stack: `boardsync-demo` (`pnpm demo`; backend `dev` `1d3dc68` + KAN-71, frontend `dev` `87835bd`; images `boardsync-backend:demo`, `boardsync-frontend:demo`, `boardsync-demo-backup`) with the seed data of `docs/runbooks/demo.md`. Never run against `boardsync-full`.

```bash
COMPOSE="docker compose -p boardsync-demo --env-file .env.full.example -f docker-compose.full.yml -f docker-compose.demo.yml"
$COMPOSE exec backup db-backup.sh                                     # 1. backup
curl -X DELETE http://localhost:8095/api/v1/boards/<demo board id> -H "Authorization: Bearer <owner token>"   # 2. damage
$COMPOSE exec postgres psql -U boardsync -d boardsync -c "update users set \"displayName\"='CORRUPTED' where email='taras.dev@example.com'"
$COMPOSE stop backend                                                 # 3. restore
$COMPOSE exec backup db-restore.sh --yes
$COMPOSE up -d --wait backend
curl http://localhost:8095/api/v1/health/ready                         # 4. verify (plus the row counts below and a login)
```

| Step            | Result                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Data before     | 4 users, 1 board, 8 cards (6 with Jira keys), 4 comments, 4 labels                                                                                                                   |
| Backup          | `db-backup: ok: /backups/boardsync-20261129-200648.dump (47017 bytes)`, 0.8 s; volume also held the dumps taken at each container start (826 B empty schema, 45 980 B after seeding) |
| Damage          | board deleted through the API (204, cascade): 0 boards, 0 cards, 0 comments, 0 labels; one user renamed with SQL                                                                     |
| Restore         | `db-restore.sh --yes` restored the newest dump; `pg_restore` itself took under 1 s (both log lines at 20:07:03), stopping the backend about 11 s                                     |
| Back to service | backend healthy again 31 s after `stop backend` (stop + restore + start + migrations check + healthcheck); `/health/ready` `{"status":"ok","database":"up"}`                         |
| Data after      | 4 users, 1 board, 8 cards (6 keyed), 4 comments, 4 labels; the renamed user is "Taras Shevchuk" again; owner login works and `GET /boards/<id>` returns 200                          |

Outcome: pass. RPO on this stack is the age of the newest dump (daily at 03:00 plus one at every container start); the measured RTO for a small database is about half a minute.
