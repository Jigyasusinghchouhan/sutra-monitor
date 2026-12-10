# Backup and restore

## What to protect
1. **Postgres** (all monitoring data, config, users, incidents).
2. **`MONITOR_ENCRYPTION_KEY`**. A database restore without this key leaves encrypted channel credentials unusable. Store it in a password manager or secrets vault, separate from DB backups.
3. Your `.env.prod` / Helm values (without the DB these are cheap to recreate, but keep them).

## Logical backups (`scripts/backup-db.sh`)
Custom-format `pg_dump`, verified with `pg_restore --list`, rotated (`BACKUP_KEEP`, default 14), optional S3 copy (`BACKUP_S3_URI`). Output goes to `BACKUP_DIR` (default `~/backups`, mode 0700) with a checksum line appended to `backup-manifest.log`. Pick one source:
```sh
# Compose stack: no host pg tools and no published port needed
PG_CONTAINER=$(docker compose -f docker-compose.prod.yml ps -q postgres) scripts/backup-db.sh
# Any reachable Postgres (needs pg_dump/pg_restore on the host)
DATABASE_URL_OVERRIDE="postgres://sutra:PASS@db.internal:5432/sutra_monitor" scripts/backup-db.sh
# RDS: set DB_* in .env / .env.local; TLS is verified against certs/rds-global-bundle.pem
scripts/backup-db.sh
```
Kubernetes: enable the chart's CronJob (`--set backup.enabled=true`; daily, keeps `backup.keep` dumps on a PVC that survives `helm uninstall`) and copy dumps off-cluster, or `kubectl -n sutra exec sts/<release>-sutra-postgres -- pg_dump -U sutra -Fc sutra_monitor > monitor.dump`. Schedule the script daily with cron or the systemd timer in `deploy/systemd/`, ship copies off-host, and alert when the newest backup is older than 26 h. A logical dump's RPO equals the backup interval.

**Client version:** `pg_dump` can read older servers, but a `pg_restore` NEWER than the target server fails with `unrecognized configuration parameter "transaction_timeout"` (PG 17 client into a 16 server). Use `PG_CONTAINER` mode or a client of the same major version as the server.

## Restore (`scripts/restore-db.sh`)
```sh
# 1. stop writers
docker compose -f docker-compose.prod.yml stop web worker      # k8s: scale web to 0 and the worker to 0
# 2. restore (prompts for the DB name; --yes skips the prompt)
PG_CONTAINER=$(docker compose -f docker-compose.prod.yml ps -q postgres) scripts/restore-db.sh monitor-XXXX.dump
#    or, against any server (matching client version): TARGET_URL=postgres://sutra:PASS@host:5432/sutra_monitor scripts/restore-db.sh monitor-XXXX.dump
# 3. bring schema to current code, then start
docker compose -f docker-compose.prod.yml run --rm migrate node scripts/migrate.mjs --status
docker compose -f docker-compose.prod.yml up -d
```
Restoring into a fresh empty database is the safest form (create it, restore, then switch `DATABASE_URL`). The script uses `--clean --if-exists --exit-on-error`, so it stops on the first error instead of leaving a half-restored mix silently, and prints row counts for `servers`, `checks`, `incidents`, `admins` plus the migration ledger size so you can compare with the source.

## Restore drill (do quarterly, and after any major upgrade)
1. Take a backup (`scripts/backup-db.sh`) and note its row counts: `select count(*) from servers/checks/incidents/admins`.
2. Prove it restores into a throwaway Postgres: `scripts/restore-check.sh ~/backups/monitor-<stamp>.dump` (starts a throwaway `postgres:16-alpine` container with no published port, restores inside it, prints ledger/row counts, deletes it). Needs only Docker; set `PG_IMAGE` to your production major version.
3. Optional full drill: restore into a scratch environment with `restore-db.sh`, run `node scripts/migrate.mjs --status` (no drift), start web+worker against it with the **escrowed** `MONITOR_ENCRYPTION_KEY`, log in, open a notification channel and confirm it decrypts (use "send test"). Do **not** run a scratch worker against production-targets with live alerts enabled unless you disable channels first; it will page people.
4. Record date, dump name, restore duration (your real RTO), and any problems.
A backup that has not passed step 2 is unverified.

## Continuous archiving / PITR (RPO of seconds to minutes)
Dumps cannot restore to an arbitrary time. For PITR:
- **Managed Postgres (RDS, Cloud SQL, etc.)**: enable automated backups with a retention window (7-35 days). Point-in-time restore creates a *new* instance; repoint `DATABASE_URL` and run migrations `--status`. Keep logical dumps too as an independent copy.
- **Self-managed**: use `pgBackRest` or `WAL-G` (or `barman`): set `wal_level=replica`, `archive_mode=on`, `archive_command` to push WAL to object storage, plus scheduled base backups. Restore = fetch a base backup, set `restore_command` and `recovery_target_time`, start Postgres, then `select pg_wal_replay_resume()` once verified. The compose/Helm bundled Postgres is not configured for archiving; to enable it mount a custom `postgresql.conf` or use `-c` flags and add your tool's sidecar. This is guidance, not tested here.
- Test PITR with the same drill cadence; an unrehearsed PITR usually fails on the first real attempt.

## Disaster checklist
Have (a) latest dump off-host, (b) the encryption key, (c) the image tag that matches the schema, (d) DNS control to repoint. Restore -> migrate -> start worker last -> verify `/api/ready`.
