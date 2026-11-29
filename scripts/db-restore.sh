#!/bin/sh
# Restore a backup into the configured database (DROPS and recreates it).
#   docker compose exec backup db-restore.sh --yes [/backups/boardsync-....dump]
# Without a file argument the newest dump in BACKUP_DIR is used.
# Env: PGHOST PGPORT PGUSER PGDATABASE, PGPASSWORD or DB_PASSWORD_FILE, BACKUP_DIR.
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
export PGHOST="${PGHOST:-postgres}"
: "${PGUSER:?PGUSER is required}" "${PGDATABASE:?PGDATABASE is required}"

log() { echo "$(date '+%Y-%m-%dT%H:%M:%S%z') db-restore: $*"; }
fail() { log "FAILED: $*"; exit 1; }

confirmed="${CONFIRM:-}"
file=""
for a in "$@"; do
  case "$a" in
    --yes) confirmed=yes ;;
    -*) fail "unknown option $a" ;;
    *) file="$a" ;;
  esac
done
[ "$confirmed" = yes ] || fail "refusing to drop database $PGDATABASE: pass --yes (or CONFIRM=yes)"

if [ -n "${DB_PASSWORD_FILE:-}" ]; then
  [ -r "$DB_PASSWORD_FILE" ] || fail "cannot read $DB_PASSWORD_FILE"
  PGPASSWORD="$(cat "$DB_PASSWORD_FILE")"
  export PGPASSWORD
fi

if [ -z "$file" ]; then
  # shellcheck disable=SC2012  # names are ours (boardsync-*.dump), no odd characters
  file="$(ls -1t "$BACKUP_DIR"/boardsync-*.dump 2>/dev/null | head -n 1 || true)"
  [ -n "$file" ] || fail "no boardsync-*.dump in $BACKUP_DIR"
fi
[ -s "$file" ] || fail "$file not found or empty"
pg_restore --list "$file" >/dev/null || fail "$file is not a readable archive"

log "restoring $file into $PGDATABASE on $PGHOST"
psql -X -q -o /dev/null -v ON_ERROR_STOP=1 -d postgres -v db="$PGDATABASE" <<'SQL'
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE datname = :'db' AND pid <> pg_backend_pid();
DROP DATABASE IF EXISTS :"db" WITH (FORCE);
CREATE DATABASE :"db";
SQL
pg_restore --clean --if-exists --no-owner --exit-on-error -d "$PGDATABASE" "$file" || fail "pg_restore failed"
log "ok: $PGDATABASE restored from $file"
