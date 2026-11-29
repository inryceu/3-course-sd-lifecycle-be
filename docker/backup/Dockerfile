# Backup sidecar: same Postgres client version as the server, tzdata baked in so
# nothing is downloaded at container start. busybox crond is already in Alpine.
FROM postgres:16-alpine
RUN apk add --no-cache tzdata
COPY scripts/db-backup.sh scripts/db-restore.sh /usr/local/bin/
COPY docker/backup/entrypoint.sh /usr/local/bin/backup-entrypoint.sh
RUN chmod 0755 /usr/local/bin/db-backup.sh /usr/local/bin/db-restore.sh /usr/local/bin/backup-entrypoint.sh
ENV TZ=Europe/Kyiv
ENTRYPOINT ["/usr/local/bin/backup-entrypoint.sh"]
