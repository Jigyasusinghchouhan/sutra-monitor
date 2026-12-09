# Architecture

## Components

| Component | Where | Role |
|---|---|---|
| **web** | Docker (`Sutra-monitor-web`), bound to `127.0.0.1:3000` | Dashboard + REST API (Next.js 16). Agent API under `/api/agent/*`. Public, cached `/api/status`. |
| **worker** | Docker (same image, `node apps/worker/dist/index.js`) | The only evaluator: probes website/SSL checks, evaluates incidents, queues + delivers notifications, rolls up results, partitions and purges data. Single instance (advisory lock `847291003`). |
| **agent** | Host systemd unit `monitor-agent` (`/opt/monitor-agent`) | Every ~10 s: posts a heartbeat (host resources, systemd units, Docker inventory) and check results; polls for restart/log commands. |
| **nginx** | Host | TLS, HSTS, rate limits, request limits. `deploy/nginx/` |
| **watchdog** | Host systemd timer | Independent alarm if the app/worker/containers/backups fail. `scripts/watchdog/` |
| **PostgreSQL** | AWS RDS (TLS verified with the vendored CA bundle) | All state. |

## Data flow

1. **Agent → API.** `POST /api/agent/heartbeat` (inventory, resources; bumps `servers.last_heartbeat`), then `POST /api/agent/results`.
   Results are de-duplicated atomically: `(check_id, idempotency_key)` is claimed in `check_result_keys` (PRIMARY KEY) in the same
   statement that inserts the row, so retries/restarts/concurrent duplicates store exactly one row. Out-of-order results keep their
   observed time (clamped to the last hour, never future).
2. **Worker cycle** (every 5 s, never overlapping): sweep server status (`active`↔`stale`), ensure a heartbeat check per live server,
   run due probes (respecting each check's `interval_sec`, last-run time read from the DB), evaluate incidents, queue reminders/escalations,
   deliver notifications.
3. **Incident evaluation** is one transaction per check under a per-check advisory lock: consecutive-failure/success counting →
   open/resolve incident **and** its notification rows commit together. One active incident per check (partial unique index).
4. **Notification delivery** is a leased state machine (below). Channels: Teams, SMTP, Power Automate (+ a separate escalation webhook).

## Check types and false-alert reduction

Worker-run (no server): `website`, `ssl` (cert expiry, `warnDays`), `domain` (registration expiry via RDAP, rdap.org -> registry, `warnDays`), `dns` (resolve a record type, optional expected value),
`tcp` (connect to host:port), `heartbeat` (passive cron check-in). Every outbound probe is SSRF-guarded (`validateTargetHost` at save time, `guardedLookup`/`safeFetch` at connect time; DNS probes
refuse internal names). Code: `apps/worker/src/extra-probes.ts`.

* **Heartbeat/cron:** the job calls `GET|POST /api/heartbeat/<token>` (token shown once; only its SHA-256 is stored in `checks.heartbeat_token_hash`; rotate via
  `POST /api/checks/{id}/heartbeat-token`). The ping bumps `checks.last_ping_at`; the worker re-evaluates every 30 s and records `fail` when no ping arrived within `interval_sec` (expected period) +
  `config.graceSec`. Before the first ping the result is `unknown` until the window passes.
* **False-alert reduction** (per check, all optional; the incident state machine itself is unchanged: `failure_threshold` consecutive failures open, `recovery_threshold` consecutive OKs resolve):
  `failure_threshold` (default 2; 1 for heartbeat) is the retry count; `retry_interval_sec` re-probes a failing check sooner until the threshold is reached (not once an incident is open);
  `confirmations` (0-3) re-probes immediately (2 s apart) and records a failure only if every re-probe also fails; `flap_cooldown_minutes` overrides the global flapping cooldown (NULL = global).

## Notification state machine (`notifications.status`)

```
pending ─claim(lease 120s, attempts+1)─► sending ─ok──► sent        (escalation ⇒ incidents.escalated_at set HERE, not at queue time)
   ▲                                        │fail
   │ manual retry                           ▼
exhausted ◄─ attempts ≥ max_attempts ◄─ retrying (backoff 15 s … 15 min, ±20 % jitter, ≈1.5 h total)
   │
   └─► system alert + delivery_failure notice via ANOTHER configured channel + "Alert delivery problem" in the UI

skipped  = deliberately not sent (channel_not_configured: …, incident_resolved_before_delivery). Never counted as a failure.
```
A worker that dies mid-send leaves a `sending` row whose lease expires; the next worker reclaims it (at-least-once; the attempt is already counted,
so a poison row exhausts instead of looping). Flapping cooldown **defers** a new incident's external notices instead of dropping them; the stale-notice check
then skips them if the incident recovered, so a flapper is quiet and a persistent failure still pages.

## Server lifecycle

`pending` → (enroll) `active` ⇄ `stale` (no heartbeat for `MONITOR_AGENT_OFFLINE_TIMEOUT_MS`, default 90 s) → `revoked`.
A heartbeat check per live server turns a silent agent into a critical, actionable incident ("No heartbeat from X … checks on this server are NOT
being monitored"). Revoking a server archives that check, resolves its incident and revokes its credentials.

## Monitoring the monitor

* Dashboard banner **MONITORING STOPPED** when the worker has not completed a cycle for 2 min (`/api/pipeline`, computed in `apps/worker/src/pipeline-status.ts`).
* `MONITOR_DEADMAN_URL` (optional): the worker pings an external dead-man's-switch every minute **only while the pipeline is healthy**.
* Host watchdog (independent of everything above) alerts a webhook after 2 consecutive bad minutes and again on recovery.
* `system_alerts` table: persistent, visible failures of background tasks (rollup, retention, partitions, exhausted notifications).

## Data lifecycle

| Data | Where | Retention |
|---|---|---|
| Raw check results | `check_results`, daily range partitions on `received_at` (+ DEFAULT safety net) | 3 days (was 45); whole partitions are dropped |
| Hourly rollups (uptime, latency) | `check_result_hourly` | 400 days; every uptime/status query reads this, not raw rows |
| Result de-dup keys | `check_result_keys` | 7 days |
| Notifications / system alerts | tables | 180 days / 30 days after resolve |
| Audit log | `audit_log` (append-only by trigger) | 400 days (purge allowed only beyond that) |
| Sessions / login attempts / resource metrics | tables | expired+1 day / 30 days / 30 days |

Defaults come from `RETENTION_*` env vars (`apps/worker/src/retention-config.ts`); admins can override them under Configuration > System (stored in `system_settings`, applied at the next 6-hourly run). Storage usage is shown on the same page.

## Schema management

`scripts/migrate.mjs` — ledger table `schema_migrations` (id, SHA-256 checksum, applied_at, success, duration), one transaction per file,
advisory lock, refuses to run if an applied file changed. Adopting the existing hand-migrated database:
`node scripts/migrate.mjs --baseline-through 030_log_requests.sql`, then run normally. `scripts/partition-check-results.mjs` is the one-time
online cutover of `check_results` to the partitioned table (see RUNBOOK).

> Public URL: https://monitor.example.com (nginx alias legacy.monitor.example.com kept for enrolled agents). `NEXT_PUBLIC_APP_URL` is read at runtime by the web and worker containers.
