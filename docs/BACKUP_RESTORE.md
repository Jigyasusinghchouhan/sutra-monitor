# Backup and restore

## What to protect
1. **Postgres** (all monitoring data, config, users, incidents).
2. **`MONITOR_ENCRYPTION_KEY`**. A database restore without this key leaves encrypted channel credentials unusable. Store it in a password manager or secrets vault, separate from DB backups.
3. Your `.env.prod` / Helm values (without the DB these are cheap to recreate, but keep them).

## Logical backups (`scripts/backup-db.sh`)
Custom-format `pg_dump`, verified with `pg_restore --list`, rotated (`BACKUP_KEEP`, default 14), optional S3 copy (`BACKUP_S3_URI`). The script reads `.env`/`.env.local` for `DB_*`, or set `DATABASE_URL_OVERRIDE` for any Postgres, e.g. the compose DB:
```sh
DATABASE_URL_OVERRIDE="postgres://sutra:PASS@127.0.0.1:5432/sutra_monitor" scripts/backup-db.sh   # needs pg client tools and a reachable port
# or without publishing a port:
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U sutra -Fc sutra_monitor > monitor-$(date -u +%Y%m%dT%H%M%SZ).dump
```
Kubernetes: `kubectl -n sutra exec sts/sutra-sutra-postgres -- pg_dump -U sutra -Fc sutra_monitor > monitor.dump` (adjust name; or a CronJob running `pg_dump` against your external DB). Schedule daily via cron or a systemd timer, ship copies off-host, and alert when the newest backup is older than 26 h. A logical dump's RPO equals the backup interval.

## Restore (`scripts/restore-db.sh`)
```sh
# 1. stop writers
docker compose -f docker-compose.prod.yml stop web worker      # k8s: scale web to 0 and delete the worker pod/scale to 0
# 2. restore (prompts for the DB name; --yes skips the prompt)
TARGET_URL=postgres://sutra:PASS@127.0.0.1:5432/sutra_monitor scripts/restore-db.sh monitor-XXXX.dump
# 3. bring schema to current code, then start
node scripts/migrate.mjs --status && node scripts/migrate.mjs     # or `docker compose ... run --rm migrate`
docker compose -f docker-compose.prod.yml up -d
```
Restoring into a fresh empty database is the safest form (create it, point `TARGET_URL` at it, then switch `DATABASE_URL`). The script uses `--clean --if-exists --exit-on-error`, so it stops on the first error instead of leaving a half-restored mix silently.

## Restore drill (do quarterly, and after any major upgrade)
1. Take a backup (`scripts/backup-db.sh`) and note its row counts: `select count(*) from servers/checks/incidents/admins`.
2. Prove it restores into a throwaway Postgres: `scripts/restore-check.sh ~/backups/monitor-<stamp>.dump` (starts `postgres:16-alpine`, restores, compares ledger/rows, deletes the container). Needs `pg_restore`/`psql` on the host.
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
