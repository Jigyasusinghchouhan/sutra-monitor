# Runbook

Hosts: dashboard/worker/nginx on `Sutra-Stage-Aws` (`MONITOR_ENV_NAME` labels the environment chip in the UI — set it to what this really is).
Nothing below restarts anything unless the step says so. Commands assume the repo at `/home/ubuntu/Sutra-Prod-Monitor`.

## 1. Deploying (safe order)

New migrations are **additive and backwards compatible** with the currently running code; the new code is **not** compatible with the old schema, and the new worker's
rollups would scan the whole unpartitioned results table every minute. So the order is fixed:

**Pre-flight (read-only):**
1. Agent env (`/etc/monitor-agent/monitor-agent.env`, root-only): `MONITOR_URL` must be `https://…` (the new agent refuses plain http except loopback) and `MONITOR_CREDENTIAL_PATH` must be under `/var/lib/monitor-agent`.
2. `.env` and `.env.local` must not disagree on `DB_*` (`deploy.sh` checks). Add `MONITOR_ENV_NAME` (and optionally `MONITOR_DEADMAN_URL`) to `.env.local`.
3. List existing website/SSL checks that point at private/internal hosts — SSRF protection will start failing them (set `MONITOR_ALLOW_PRIVATE_TARGETS=true` only if intended).
4. Keep the pre-hardening image addressable for rollback (`deploy.sh --apply` does this automatically: `Sutra-monitor-web:pre-hardening`).

**Deploy** (use `/usr/bin/node` first in `PATH`; docker needs sudo on this host — `deploy.sh` detects it, or pass `DOCKER="sudo docker"`):
1. `scripts/backup-db.sh` then `DOCKER="sudo docker" scripts/restore-check.sh ~/backups/monitor-<stamp>.dump` (proves the backup restores).
2. **Adopt the hand-migrated DB once:** `node scripts/migrate.mjs --baseline-through 030_log_requests.sql`, then `node scripts/migrate.mjs --status` (031+ must be PENDING).
3. `node scripts/migrate.mjs` (031–034; additive, seconds; safe while the old containers run).
4. **Partition cutover, before the new worker:** `node scripts/partition-check-results.mjs --dry-run`, then for real — not near the 02:30 backup window (pg_dump's locks can delay the swap). Online; old table kept as `check_results_legacy`.
5. `scripts/deploy.sh` (dry run: tests, build, gates) then `scripts/deploy.sh --apply` (backup, migrate, `compose up -d web worker`, waits for both healthchecks, prints the exact rollback command if unhealthy). Port 3000 becomes loopback-only here.
6. Verify: `/api/ready`, dashboard banner absent, `docker logs …worker-1` shows `maintenance_rollup` progressing (`maintenance_state.rollup_watermark`); uptime fills in over ~15 minutes (30 days of rollups backfill 48 h per minute).

**Edge and host (each a separate, deliberate step):**

| Step | Command | Effect |
|---|---|---|
| nginx | The live site is a **regular file** `/etc/nginx/sites-enabled/app-infra.sutra.breezestay.in` (not a symlink): back it up, replace it with `deploy/nginx/sutra.breezestay.in.conf` (serves sutra.breezestay.in + the app-infra alias; see "Production domain cutover"), put `deploy/nginx/00-monitor-limits.conf` in `/etc/nginx/conf.d/`, then `sudo nginx -t && sudo systemctl reload nginx`. Shared server: the limits file only declares zones; status codes are set inside our server block. TLS key must be `root:root 0600` (done). | HSTS, rate limits, request limits. Reload only. |
| agent | `scripts/deploy-agent.sh` (stages) then `sudo systemctl restart monitor-agent` (or `--restart`). **Web first.** Before restarting, test the sandbox: `systemd-run --wait --pipe -p NoNewPrivileges=true -p CapabilityBoundingSet= … /opt/monitor-agent/bin/node -e …` (see the property list in the unit). Watch `journalctl -u monitor-agent` for `credential_rotated` and absence of 401s. | Hardened unit, root-owned node. The live credential (no expiry) rotates on first heartbeat. |
| watchdog | `scripts/watchdog/install.sh`; put `WATCHDOG_WEBHOOK_URL=` (and `WATCHDOG_BACKUP_MANIFEST=/home/ubuntu/backups/backup-manifest.log`) in `/etc/monitor-watchdog.env` | Independent alarm. |
| backups | copy `deploy/systemd/monitor-backup.*` to `/etc/systemd/system/`, `systemctl enable --now monitor-backup.timer` | Daily 02:30 logical backup (14 kept). |
| journald | copy `deploy/journald/monitor.conf` to `/etc/systemd/journald.conf.d/` | Caps the journal. Effective at next journald restart; `journalctl --vacuum-size=1G` to shrink now. |
| UI | Settings → set the escalation webhook; historic failed notifications were converted to `skipped` (`legacy_failure_before_delivery_redesign`) — do not retry them | Escalation can deliver. |
| later | after a few days: `DROP TABLE check_results_legacy;` | Reclaims ~840 MB. |

Environment variables (all optional unless noted): `MONITOR_ENV_NAME`, `MONITOR_DEADMAN_URL`, `MONITOR_BOOTSTRAP_TOKEN` (leave unset), `MONITOR_AGENT_OFFLINE_TIMEOUT_MS`, `MONITOR_AGENT_CREDENTIAL_DAYS`,
`MONITOR_SESSION_IDLE_MINUTES`, `MONITOR_SESSION_ABSOLUTE_HOURS`, `MONITOR_MAINTENANCE_OPEN_ENDED_MAX_HOURS`, `MONITOR_MAX_AUTO_CHECKS_PER_SERVER`, `MONITOR_ALLOW_INTERNAL_NETWORKS` (true = websites on private RFC1918 addresses may be monitored; loopback/link-local/metadata stay blocked — set it if you monitor internal sites), `MONITOR_ALLOW_PRIVATE_TARGETS` (allows everything, leave unset),
`MONITOR_ALLOW_INSECURE_HTTP` (agent, lab only), `DB_ALLOW_UNVERIFIED_TLS`, `DB_STATEMENT_TIMEOUT_MS`, `RETENTION_*` (audit retention is clamped to ≥ 400 days by the DB trigger).

## 2. Rollback

Images are tagged with the git commit (`Sutra-monitor-web:<sha>`); `backups/deploy-history.log` records each deploy and its predecessor.

```bash
IMAGE_TAG=<previous-sha> docker compose up -d web worker
```
Migrations are additive and stay applied (old code ignores the new columns/tables). The one exception to "just roll back": after the partition cutover
the live table is the partitioned one; old code works against it unchanged. If a bad migration must be undone, restore the pre-deploy dump (§3) into a
scratch DB first and compare — do not restore over production without a decision from the owner.

## 3. Backup & restore

* **Primary**: RDS automated backups / point-in-time recovery (verify in the console — see §6).
* **Independent copy**: `scripts/backup-db.sh` (daily timer, also run by `deploy.sh --apply`). Output `~/backups/monitor-<stamp>.dump` (mode 0600), verified with `pg_restore --list`, manifest in `backup-manifest.log`. Optional off-host copy: `BACKUP_S3_URI=s3://…`.
* **Prove it restores**: `DOCKER="sudo docker" scripts/restore-check.sh ~/backups/monitor-<stamp>.dump` restores into a throwaway container and counts rows. Do this after the first backup and after any schema change.
* **Restore for real**: create a fresh database, `pg_restore --no-owner -d <db> <dump>`, point `DB_*` at it, redeploy. Then re-check the encryption key matches (secrets in the dump are ciphertext).

## 4. Disaster recovery (host lost)

1. New host: Docker, nginx, Node 22. `git clone` the repo, restore `.env`/`.env.local` from your secret store (they are **not** in git), restore `MONITOR_ENCRYPTION_KEY` from escrow (without it SMTP/webhook secrets are unrecoverable — re-enter them in Settings).
2. Point `DB_*` at the RDS instance (or a restored one), `scripts/deploy.sh --apply`, install nginx + certs (`/etc/nginx/cert/…`, key `0600`), update DNS.
3. Re-enroll agents: dashboard → server → *new enrollment token* (works for existing servers; it supersedes old credentials), run the agent installer with it.
4. Install watchdog + backup timer. Recovery targets: RPO = RDS PITR (minutes) / last daily dump; RTO ≈ 1 h with the above in hand.

## 5. When something breaks

| Symptom | Likely cause | Do |
|---|---|---|
| Red banner **MONITORING STOPPED** | Worker not completing cycles | `docker logs Sutra-prod-monitor-worker-1 --tail 100`; look for `loop_hung`, `lock_*`, DB errors. The worker exits and Docker restarts it by design on lock loss/hang. |
| "Alert delivery problem" pill | Notifications exhausted/overdue | Incident page → Delivery → fix the channel in Settings → **Retry**. `system_alerts` has details. |
| Server shows `stale` + critical incident "No heartbeat" | Agent/host down or network cut | `systemctl status monitor-agent`, `journalctl -u monitor-agent -n 100`. 401s in the log = credential revoked/expired → mint a new enrollment token. |
| Agent logs `credential_rotation_failed` | Web older than agent, or rotate window | Deploy web first; old credential keeps working 24 h after a rotation. |
| Escalation says "queued" but never "Escalated" | Escalation webhook unset/failing | Delivery card shows `skipped: escalation webhook not configured` or the error; fix in Settings → Notifications, then Retry. |
| Uptime page empty/low right after deploy | Hourly rollups backfilling (≤48 h of history per minute) | Wait ~1 h; `maintenance_state.rollup_watermark` shows progress. |
| `system_alerts`: `check_results_default_partition` | Daily partition creation failing | Check worker logs for `maintenance_partitions_error`; run `SELECT ensure_result_partitions('check_results'::regclass, CURRENT_DATE, CURRENT_DATE+7);` |
| Lost encryption key | — | Re-enter SMTP/webhook secrets; rotate going forward with `scripts/rotate-encryption-key.mjs` (dry run first). |
| Suspected agent credential leak | — | Dashboard → server → revoke credentials (`POST /api/servers/:id/credentials/revoke`), then re-enroll. |

## 6. Manual verification still required (not checkable from this host)

The instance role (`CWAgent_Role`) cannot call `rds:Describe*`, so these were **not** verified and need someone with console/CLI access:

```bash
aws rds describe-db-instances --query 'DBInstances[].[DBInstanceIdentifier,MultiAZ,StorageEncrypted,BackupRetentionPeriod,DeletionProtection,PubliclyAccessible,EngineVersion]'
```
Expect: `StorageEncrypted=true`, `BackupRetentionPeriod ≥ 7` (PITR needs > 0), `DeletionProtection=true`, `PubliclyAccessible=false`, `MultiAZ=true` for production. Also confirm the RDS security group only admits the app host, and the app DB role is not a superuser/`CREATEROLE` (separate a migration role from the runtime role — the audit table is append-only by trigger, but least privilege is the stronger control).
Also confirm the EC2 security group does **not** expose port 3000 (it is now loopback-bound by compose, but defence in depth) and that IMDSv2 is required with hop-limit 1.

## Agents: add a server / update an agent

Both run from this repo on any machine that can SSH to the target (needs Node 20+ locally and `sudo` on the target).

**Add a server** — create it in the dashboard (Servers -> Add server) and copy its one-time enrollment token, then:
```
MONITOR_URL=https://sutra.breezestay.in MONITOR_ENROLLMENT_TOKEN=<token> scripts/push-agent.sh user@host
```
The agent starts, enrols, and deletes the token from its env file. Repeat for each server. A lost or revoked credential
(the Agents page shows `heartbeat returned 401`) needs a fresh token for that server, same command.

**Update an agent** (keeps its credential):
```
scripts/push-agent.sh user@host              # stage the new build, nothing restarts
scripts/push-agent.sh user@host --restart    # stage and restart monitor-agent (brief heartbeat gap)
```
The Agents page shows the version each host reports; the current one is `AGENT_VERSION` in `apps/agent/src/index.ts`.

**PM2 caveat:** the hardened `apps/agent/monitor-agent.service` (`ProtectHome=true`, empty capability set) hides `/home` and
blocks `runuser`, so an agent installed with it cannot see PM2 processes (verified with `systemd-run`). PM2 monitoring
needs `/home` reachable and `CAP_SETUID CAP_SETGID CAP_DAC_READ_SEARCH CAP_AUDIT_WRITE`; this is a deliberate security trade-off, approved by the operator for PM2 monitoring.

## Agents: Docker-only (no systemd, nothing installed on the host)

One container monitors everything on the host: Docker, systemd services/timers and every user's PM2, with the dashboard's
Restart/Logs buttons. It is root-equivalent on that host (host PID namespace + SYS_ADMIN/SYS_PTRACE, needed to reach the host's
systemd and PM2); remove `pid`, `cap_add` and `MONITOR_SYSTEMD_VIA_NSENTER` from `apps/agent/docker-compose.yml` for Docker-only monitoring.

**Publish the image** (from a machine logged in to Docker Hub as `jigyasuchouhan`; version = `AGENT_VERSION` in `apps/agent/src/index.ts`):
```
docker build -f apps/agent/Dockerfile -t jigyasuchouhan/monitor-agent:0.4.1 -t jigyasuchouhan/monitor-agent:latest .
docker push jigyasuchouhan/monitor-agent:0.4.1 && docker push jigyasuchouhan/monitor-agent:latest
```
(No registry access from the target? `docker save jigyasuchouhan/monitor-agent:0.4.1 | ssh user@host docker load`.)

**New or re-created server** — create it in the dashboard first and copy its NEW one-time token. On the target, with only
`apps/agent/docker-compose.yml` in a folder (use `sudo` if your user is not in the docker group):
```
docker compose down -v 2>/dev/null          # drops any old container AND its stale credential volume
MONITOR_URL=https://sutra.breezestay.in MONITOR_ENROLLMENT_TOKEN=<token> docker compose up -d
docker logs -f monitor-agent
```
Same thing without the compose file, as a single `docker run`:
```
docker rm -f monitor-agent; docker volume rm monitor-agent-data
docker run -d --pull always --name monitor-agent --restart unless-stopped --pid=host --cap-add SYS_PTRACE --cap-add SYS_ADMIN --security-opt apparmor=unconfined \
  -e MONITOR_URL=https://sutra.breezestay.in -e MONITOR_ENROLLMENT_TOKEN=<token> -e MONITOR_SYSTEMD_VIA_NSENTER=true \
  -v /var/run/docker.sock:/var/run/docker.sock -v /:/hostfs:ro -v monitor-agent-data:/var/lib/monitor-agent \
  jigyasuchouhan/monitor-agent:latest
```

**Update an agent:** `docker compose pull && docker compose up -d` (the saved credential is kept; no new token needed).

Remove a systemd agent first if one exists: `sudo systemctl disable --now monitor-agent`. Two agents on one host fight over one server record.

## TV wall (NOC display)

`/tv` is a single-screen wall: fleet status + trends + websites + Celery, every server (up to 30), and failing checks grouped by server.
- **Unattended screen:** Configuration → Users → TV kiosk → *Create key* (one per TV), copy the link once, open it on the TV and bookmark it.
  The TV signs in read-only and renews itself; **Revoke** that row to cut a TV off. Don't use an admin login on a wall.
- **Theme:** `/tv?theme=dark` (remembered) or the ☾/☀ button. NEW = started failing in the last hour; ACK / SNOOZED = someone already handled it.
- **Agent version warning** compares each agent to the newest version in the fleet; update outdated ones (see "Agents" above).

## Production domain cutover: sutra.breezestay.in

**STATUS: NOT YET APPLIED / NOT VERIFIED.** The repo is prepared (compose default, `.env.example`, nginx config, docs); nothing below has been done or checked against DNS, TLS or the server. `nslookup` from the dev machine returned no records for either name (no usable resolver/network), so no DNS fact is known.

Primary: `https://sutra.breezestay.in`. Alias kept: `app-infra.sutra.breezestay.in` (enrolled agents use it as `MONITOR_URL`; remove only after all agents are re-pointed). The email-domain allow-list `sutra.breezestay.in` is an account policy, not a hostname; do not change it. Cookies stay host-only (no Domain), so users log in again on the new host.

1. **DNS.** Create `sutra.breezestay.in` as an A (or CNAME) record with the same target as `app-infra.sutra.breezestay.in`; the target is not in the repo, so look it up: `dig +short app-infra.sutra.breezestay.in` / `nslookup app-infra.sutra.breezestay.in`. Verify: `dig +short sutra.breezestay.in` returns the same value.
2. **Certificate SAN.** On the server: `openssl x509 -in /etc/nginx/cert/Sutra_bundle.pem -noout -ext subjectAltName`. It must list `sutra.breezestay.in` explicitly (a wildcard `*.sutra.breezestay.in` does NOT cover `sutra.breezestay.in` itself; `*.breezestay.in` would) and `app-infra.sutra.breezestay.in` (explicit or via `*.sutra.breezestay.in`). If missing, reissue before continuing.
3. **nginx.** Back up the live file, copy `deploy/nginx/sutra.breezestay.in.conf` into place (and `00-monitor-limits.conf` into `conf.d/`), then `sudo nginx -t && sudo systemctl reload nginx`.
4. **App URL.** Set `NEXT_PUBLIC_APP_URL=https://sutra.breezestay.in` in `.env.local` (the compose default now matches) and redeploy **web and worker** (`docker compose up -d web worker`): the CSRF host allow-list in `src/proxy.ts`, kiosk links and worker email links read it. It is read at runtime (no Dockerfile ARG), so no image rebuild is needed for the value itself.
5. **Verify.**
   - `curl -I http://sutra.breezestay.in` and `curl -I http://app-infra.sutra.breezestay.in` -> 301 to the https URL of the same host.
   - `curl -I https://sutra.breezestay.in` -> 200/302, with `Strict-Transport-Security` (no includeSubDomains), `X-Frame-Options`, `X-Content-Type-Options`; `curl -I https://app-infra.sutra.breezestay.in` still works.
   - Login at the new URL; in browser devtools the session cookie is `Secure`, `HttpOnly`, `SameSite=Lax`, host `sutra.breezestay.in`, no Domain. Logout clears it; login POSTs succeed (no CSRF 403).
   - An already-enrolled agent still heartbeats against the old host.
6. **Later:** re-point agents to the new `MONITOR_URL`, then drop the alias from `server_name`.
