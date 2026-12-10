# Upgrade guide

Applies to Docker Compose and Helm. Background on rollback limits and the worker singleton is in HA.md.

1. **Read the release notes** (`CHANGELOG.md`) for migrations marked as not backward compatible.
2. **Back up and verify.** Compose: `PG_CONTAINER=$(docker compose -f docker-compose.prod.yml ps -q postgres) scripts/backup-db.sh`, then `scripts/restore-check.sh <dump>`. Helm: trigger the backup CronJob (`kubectl -n sutra create job --from=cronjob/<release>-sutra-backup pre-upgrade`) or run `pg_dump` against your managed DB. Also confirm your `MONITOR_ENCRYPTION_KEY` escrow copy exists. Record the current image tag.
3. **Check migration state** (optional, catches drift early): `docker compose -f docker-compose.prod.yml run --rm migrate node scripts/migrate.mjs --status` (exit 1 means drift or a pending ledger problem).
4. **Deploy the new version.**
   - Compose: `git pull && docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build`. The `migrate` one-shot runs first and web/worker wait for it to succeed.
   - Helm: build and push `web` and `--target migrator` images with the same immutable tag, then `helm upgrade sutra deploy/helm/sutra -n sutra --reuse-values --set image.tag=NEW`. The migration Job is a `pre-upgrade` hook: if it fails, the upgrade aborts and the old pods keep serving.
5. **Verify.** `/api/ready` returns ok for the database and worker; `docker compose logs migrate` (or `kubectl logs job/...-migrate`) shows "migrations up to date"; no `worker_start_error` in worker logs.
6. **Roll back** (code only): Compose, re-deploy the previous `IMAGE_TAG`; Helm, `helm rollback sutra <revision>`. Migrations have no down scripts and are intended to be additive, so older code usually runs on the newer schema, but that is not guaranteed per release. If data was damaged, stop web and worker, restore the pre-upgrade dump (BACKUP_RESTORE.md), then deploy the old tag.

Notes
- Never edit an already-applied migration file: the runner refuses it (checksum drift). Add a new migration.
- Pin `IMAGE_TAG` / `image.tag` to an immutable value in production so a rollback is a one-line change.
- A Postgres major upgrade is separate: dump with the old server, restore into a new volume/instance running the new major, run `migrate.mjs --status`, then switch.
