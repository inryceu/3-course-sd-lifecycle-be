#!/bin/sh
# Writes the crontab from BACKUP_SCHEDULE (default: 03:00 daily, in TZ) and runs crond.
set -eu
schedule="${BACKUP_SCHEDULE:-0 3 * * *}"
# Job output goes to the container log (PID 1 stdout/stderr).
printf '%s /usr/local/bin/db-backup.sh >/proc/1/fd/1 2>/proc/1/fd/2\n' "$schedule" >/etc/crontabs/root
echo "backup: schedule '$schedule' TZ=${TZ:-UTC}, retention ${BACKUP_RETENTION_DAYS:-7} days"
# One backup at start: proves credentials/connectivity and makes the healthcheck go green.
# A failure is logged and reflected by the healthcheck; crond still starts.
/usr/local/bin/db-backup.sh || true
exec crond -f -l 8 -L /dev/stdout
