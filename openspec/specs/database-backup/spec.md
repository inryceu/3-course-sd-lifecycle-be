# database-backup Specification

## Purpose

Defines daily PostgreSQL backups with 7-day retention, a health signal and a scripted restore for all BoardSync Compose stacks.

## Requirements

### Requirement: Daily scheduled backup
The system SHALL run a PostgreSQL backup once per day at 03:00 Europe/Kyiv against each Compose stack's database, from a `backup` service that needs no network access to start.

#### Scenario: Backup runs at scheduled time
- **WHEN** the backup container's `crond` reaches 03:00 Europe/Kyiv
- **THEN** it runs `scripts/db-backup.sh`, which writes a custom-format dump to the backup volume and logs the result

### Requirement: Dated, atomic, verified backup files
Each backup SHALL be a custom-format dump (`pg_dump -Fc --no-owner --no-acl`) named `boardsync-YYYYmmdd-HHMMSS.dump`, written to a temporary file and renamed only after the archive is verified (`pg_restore --list` succeeds, size greater than zero).

#### Scenario: Successful backup
- **WHEN** a backup completes
- **THEN** `boardsync-YYYYmmdd-HHMMSS.dump` exists in the volume, `.last-success` is updated and the script exits 0

#### Scenario: Failed dump
- **WHEN** `pg_dump` fails (for example a wrong password)
- **THEN** no `boardsync-*.dump` is created, the script logs `FAILED` and exits non-zero, `.last-success` is not updated and no file is deleted

### Requirement: Seven-day retention
The system SHALL delete `boardsync-*.dump` files older than `BACKUP_RETENTION_DAYS` (default 7) days, and only after a successful new backup.

#### Scenario: Old backup is cleaned up
- **WHEN** a backup succeeds and a `boardsync-*.dump` file is older than 7 days
- **THEN** that file is removed, files younger than 7 days and files of other names are kept

### Requirement: Backup health signal
The `backup` service SHALL report unhealthy when no backup succeeded in the last 26 hours.

#### Scenario: Missed backups
- **WHEN** `.last-success` is older than 26 hours or missing after the start period
- **THEN** the container healthcheck fails

### Requirement: Restore script and runbook
The system SHALL provide `scripts/db-restore.sh`, which requires explicit confirmation (`--yes` or `CONFIRM=yes`), terminates other connections, recreates the configured database and restores a dump with `pg_restore --clean --if-exists --no-owner --exit-on-error`, and a runbook (`docs/runbooks/db-restore.md`) with working commands for every stack.

#### Scenario: Restore without confirmation
- **WHEN** the script runs without `--yes` or `CONFIRM=yes`
- **THEN** it exits non-zero and changes nothing

#### Scenario: Restore onto an empty or missing database
- **WHEN** an operator runs the script with `--yes` while other sessions are open, or when the database does not exist
- **THEN** the database contains the backed-up data afterwards
