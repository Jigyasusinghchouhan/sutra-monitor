# High availability and capacity

## Web: safe to run many replicas
The web tier is stateless (sessions and state live in Postgres). Run 2+ replicas behind any load balancer; the Helm chart does this with an HPA (2-6), `maxUnavailable: 0` rolling updates, a PodDisruptionBudget and host-level topology spread. Readiness uses `/api/ready`.

## Worker: exactly ONE active instance
Read from `apps/worker/src/index.ts`: at startup the worker opens a dedicated connection and takes a **session-level Postgres advisory lock** (`pg_try_advisory_lock(847291003)`). If the lock is already held it logs "Another worker instance already holds the lock" and **exits 1**, so a second copy never runs duplicate checks. While running, it re-verifies the lock every 15 s and **exits** if the connection drops or the lock is lost (so a supervisor restarts it into a clean state). Postgres frees the lock when the holder's connection ends, including on crash.

Consequences:
- The worker is **not horizontally scalable**; extra replicas are idle-by-crashloop at best. There is no leader-election standby: failover is "supervisor restarts the process" (Kubernetes/Compose `restart`). Expect a detection gap of roughly one restart plus up to the lock/health window (tens of seconds); a hot-standby that waits on the lock instead of exiting does not exist today.
- Never run an old and a new worker at once: the chart uses `strategy: Recreate`. With Compose, do not `--scale worker=2`.
- A short-lived advisory lock via a transaction pooler (PgBouncer **transaction** mode) would be broken: the worker needs a **direct** session connection to Postgres (or PgBouncer session mode). Same for `scripts/migrate.mjs`, which also takes an advisory lock.
- `/api/ready` reports worker freshness (<60 s since last cycle), so a dead worker is visible externally; also alert on it.
- Scaling checks beyond one worker means vertical scaling (`MONITOR_CHECK_CONCURRENCY`, CPU) or the remote probes (`apps/probe`).

## Database
- Single Postgres primary is the SPOF. Use managed Postgres with Multi-AZ/standby, or Patroni/CloudNativePG (not bundled). The bundled StatefulSet is single-instance, not HA.
- **Connection budget** = `web replicas x DB_MAX_CONNECTION` (default 10) + `DB_MAX_CONNECTION` of worker (8) + 1 lock connection + migrations + admin. 6 web pods => ~70. Keep it under ~80% of `max_connections` (default 100), or raise `max_connections` / put PgBouncer (**session** mode for the worker and migrator, transaction mode is only possibly fine for web; untested, the app uses `statement_timeout` and per-connection settings) in front.
- Lower `DB_MAX_CONNECTION` per pod when the HPA ceiling rises.

## Capacity sizing (ESTIMATES, not benchmarks)
These are planning heuristics extrapolated from the design (one worker process, check concurrency, 5 s cycle); measure on your hardware before committing.

| Scale | Checks | Agents (60 s heartbeat) | Web | Worker | Postgres |
|---|---|---|---|---|---|
| Small | up to ~200 (~3-5 checks/s) | up to ~50 | 2 x 0.25 vCPU / 384 MiB | 0.25 vCPU / 256 MiB | 1 vCPU / 2 GiB, 20 GB |
| Medium | ~1,000 (~15-20/s) | ~250 | 2-3 x 0.5 vCPU | 1 vCPU / 512 MiB | 2 vCPU / 4-8 GiB, 100 GB |
| Large | ~5,000 (~80/s) | ~1,000 (~16 heartbeats/s) | 4-6 x 1 vCPU | 2 vCPU, raise concurrency | 4+ vCPU / 16 GiB, partitioned results, 500 GB+ |

Rules of thumb: roughly 100-250 agents per web vCPU (heartbeat ingest is small JSON + inserts, DB-bound); about 1 check/s per 0.1-0.2 vCPU of worker for HTTP checks; storage grows with `check_results` (see retention settings and `scripts/partition-check-results.mjs`). Beyond ~5,000 checks the single worker is the ceiling.

## Upgrade procedure (short form; full guide in UPGRADE.md)
1. Back up (`scripts/backup-db.sh`) and verify (`scripts/restore-check.sh`). Record the current image tag.
2. Build and push the new immutable tag (web and migrator).
3. Migrations are additive/backward compatible with the previous version, so old pods keep serving while they run.
   - Helm: `helm upgrade ... --set image.tag=NEW` (Job runs first as a pre-upgrade hook; the upgrade aborts if it fails, leaving old pods running).
   - Compose: `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build`.
4. Web rolls with zero unavailable pods; the worker is recreated (a brief pause in checks, no duplicates).
5. Verify `/api/ready` returns database and worker healthy; check logs for `worker_start_error`.

## Rollback
- Code only: `helm rollback sutra <rev>` or redeploy the previous tag. Migrations are additive, so the older code normally runs on the newer schema, but this is **not guaranteed** for any given release; read the release notes/CHANGELOG. Do not manually undo migrations; there are no down scripts.
- If a migration broke data: stop web and worker, restore the pre-upgrade backup (BACKUP_RESTORE.md), then deploy the previous tag.
