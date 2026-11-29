#!/bin/sh
# Daily PostgreSQL backup. Runs inside the `backup` compose service (cron) or by hand:
#   docker compose exec backup db-backup.sh
# Env: PGHOST PGPORT PGUSER PGDATABASE, PGPASSWORD or DB_PASSWORD_FILE (Docker secret),
#      BACKUP_DIR (/backups), BACKUP_RETENTION_DAYS (7).
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-7}"
export PGHOST="${PGHOST:-postgres}"
: "${PGUSER:?PGUSER is required}" "${PGDATABASE:?PGDATABASE is required}"

log() { echo "$(date '+%Y-%m-%dT%H:%M:%S%z') db-backup: $*"; }
fail() { log "FAILED: $*"; exit 1; }

case "$RETENTION_DAYS" in '' | *[!0-9]*) fail "BACKUP_RETENTION_DAYS must be a whole number" ;; esac

if [ -n "${DB_PASSWORD_FILE:-}" ]; then
  [ -r "$DB_PASSWORD_FILE" ] || fail "cannot read $DB_PASSWORD_FILE"
  PGPASSWORD="$(cat "$DB_PASSWORD_FILE")"
  export PGPASSWORD
fi

stamp="$(date +%Y%m%d-%H%M%S)"
final="$BACKUP_DIR/boardsync-$stamp.dump"
tmp="$BACKUP_DIR/.boardsync-$stamp.dump.tmp"
trap 'rm -f "$tmp"' EXIT

# pg_dump writes the file itself (no pipe), so its exit status is not masked.
pg_dump -Fc --no-owner --no-acl -f "$tmp" || fail "pg_dump of $PGDATABASE on $PGHOST failed"
[ -s "$tmp" ] || fail "dump is empty"
pg_restore --list "$tmp" >/dev/null || fail "dump is not a readable archive"
mv "$tmp" "$final"
log "ok: $final ($(wc -c <"$final") bytes)"

# Only after a verified new dump: record success, then prune old dumps.
date +%s >"$BACKUP_DIR/.last-success"
log "retention: pruning dumps older than $RETENTION_DAYS days"
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'boardsync-*.dump' -mmin "+$((RETENTION_DAYS * 24 * 60))" -print -delete
