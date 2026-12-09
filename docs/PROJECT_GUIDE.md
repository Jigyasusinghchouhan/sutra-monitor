# Sutrar — Project Guide

Everything about this project in one place: what it is, how the parts fit together, how to run and operate it, and the
gotchas that have already cost time. Deeper dives live in the other docs (linked at the end).

> Audience: engineers and operators new to this codebase. No secrets are written here — only variable names and where to look.

---

## 1. What it is

Sutrar is an internal infrastructure-monitoring tool for Sutra's servers. It answers three questions, fast:
**what is broken right now, since when, and how do I get to the logs/restart button.**

It watches:

| Thing | How |
|---|---|
| Linux servers (CPU, memory, disk, heartbeat) | an **agent** on each server reports every ~10 s |
| Docker containers | the agent, through the Docker socket |
| systemd services & timers | the agent (stock OS units are deliberately ignored) |
| PM2 processes (per user) | the agent |
| Websites and SSL certificates | the **worker** probes them from the monitor host |
| AWS EC2 / RDS | the worker syncs from AWS + CloudWatch |
| Celery workers (Flower) | the read-only **flower-monitor** job |

When something fails it opens an **incident**, sends a notification (Teams / email / dashboard / personal subscriptions),
and shows how long it has been down. It can also restart a service, container or PM2 process from the UI (admins only).

---

## 2. Architecture

```
 agent (container or systemd, on each server) ──HTTPS──► nginx (TLS) ──► web (Next.js :3000, loopback) ──► PostgreSQL (RDS)
 website / SSL / AWS probes  ◄───────────────────────────────────────── worker (Node) ───────────────────► Teams / SMTP / Power Automate
 flower-monitor (Python, systemd timer, 1 min) ──► alert_state.json ──► read by web (read-only bind mount)
```

| Component | Where | Runs as | Job |
|---|---|---|---|
| **web** | `src/` | Docker container `Sutra-prod-monitor-web-1` | Dashboard UI + REST API + SSE live stream + agent endpoints |
| **worker** | `apps/worker/` | Docker container `Sutra-prod-monitor-worker-1` (same image as web) | Evaluates checks, opens/closes incidents, sends notifications, probes sites/SSL, syncs AWS, maintenance jobs |
| **agent** | `apps/agent/` | A container (recommended) or a systemd service on each monitored server | Collects host/Docker/systemd/PM2 state, runs checks locally, executes restart/log requests |
| **flower-monitor** | `apps/flower-monitor/` | systemd timer `flower-monitor-alert.timer` on the monitor host | Polls Flower instances, tracks Celery worker state, alerts. **Strictly read-only** |
| **PostgreSQL** | AWS RDS | managed | All state. TLS verified with `certs/rds-global-bundle.pem` |
| **nginx** | host | host service | TLS termination for `sutra.breezestay.in` (alias `app-infra.sutra.breezestay.in` kept for enrolled agents); the app listens on loopback only |

Key design choices:
- **Agent-driven, pull-light.** Agents authenticate with a per-server credential and push heartbeats/results; the server never SSHes anywhere.
- **Results are partitioned** (`check_results`, daily range partitions) and **rolled up hourly** (`check_result_hourly`) so uptime/latency graphs stay cheap.
- **One image** for web and worker (`Sutra-monitor-web:<git sha>`).

---

## 3. Repository map

```
src/app/(dashboard)/   dashboard pages (route group, behind login)      src/app/api/   REST + agent endpoints
src/app/(tv)/tv        wall-display view                                  src/app/login, status, change-password
src/components/        UI (shadcn/ui "radix-vega" + Sutra tokens in src/app/globals.css)
src/components/features/f01…f15   the 15 feature modules (see §6)
src/lib/               business logic, SQL helpers, API client, hooks (pure helpers are unit-tested)
apps/worker/src/       worker (index.ts = main loop; incidents, notifications, probes, maintenance, aws-sync, flower-sync)
apps/agent/src/        agent (index.ts, pm2.ts) + Dockerfile + docker-compose.yml + monitor-agent.service
apps/flower-monitor/   Python Flower monitor + units + README + config.example.ini
db/migrations/         numbered SQL migrations (001 … 043), applied by scripts/migrate.mjs
scripts/               deploy.sh, migrate.mjs, backup-db.sh, restore-check.sh, push-agent.sh, install-agent.sh, …
deploy/                nginx conf, systemd backup timer, journald conf (hardened configs — see §10)
docs/                  ARCHITECTURE, RUNBOOK, SECURITY, API_CONTRACT, FEATURES_PLAN, IMPLEMENTATION_RECORD, this guide
tests/                 vitest (unit) + tests/db (real-Postgres integration, skipped without TEST_DATABASE_URL)
```

Stack: **Next.js 16 (App Router, webpack builder)**, React 19, TypeScript, Tailwind v4 + shadcn/ui (Radix), `pg`, AWS SDK v3, Node 22.
> This Next.js has breaking changes versus older versions — read `node_modules/next/dist/docs/` before changing framework-level code (see `AGENTS.md`).

---

## 4. Pages (what each one is for)

| Page | Purpose |
|---|---|
| **Dashboard** `/` | Fleet health hero, KPI strip, "attention" bar, incidents by severity (14 d), resource hot spots, failing checks, live activity |
| **Servers** `/servers` | List/grid of servers with health; click a row to open it |
| **Server detail** `/servers/[id]` | Tabs: *Server Dashboard* (CPU/Mem/Disk cards, 24 h health strip, response-time, 30-day uptime heatmap, disk-full forecast, container/service health rings, Docker + Services/PM2/DB tables, timeline), *Checks*, *Configuration*. **Actions** menu: copy IP/host/id, restart, view logs, monitoring switches, enrollment token |
| **AWS** `/servers/aws` | EC2/RDS instances with CloudWatch metrics |
| **Agents** `/agents` | Every agent: status, version, last heartbeat, last error; remove server |
| **Incidents** `/incidents`, `/incidents/[id]` | Active / Acknowledged / Resolved / Deleted / Metrics (MTTA, MTTR) / Reports; acknowledge, resolve, escalate, post-mortems |
| **Checks** `/checks/[id]` | One check's history and config |
| **Websites** `/websites` | HTTP/SSL checks (added manually) |
| **Celery Workers** `/celery-workers` | Flower instances and worker tables (auto-refreshing) |
| **Notifications** `/notifications` | Delivery log and channel health |
| **Configuration** `/configuration` | Tabs for monitoring, notifications, thresholds, maintenance windows, users, audit log |
| **Profile / Change password** | Own account, personal alert preferences |
| **TV** `/tv` | Single-screen NOC wall: fleet status, KPIs, 24 h trend, websites and Celery (left); every server as a live row, up to 30, with a last-24-hours health panel for small fleets (centre); failing checks grouped by server with NEW / ACK / SNOOZED marks and how long each has failed (right). Light or dark (`?theme=dark`, or the ☾ button) |
| **Status** `/status` | Public status page (no login) |

Live updates: the browser keeps one shared **SSE** stream (`/api/stream`) and refetches (debounced) on events, falling back to polling.

---

## 5. Data model (PostgreSQL)

Core tables (all created by `db/migrations`):

| Area | Tables |
|---|---|
| Identity & audit | `admins`, `admin_sessions`, `login_attempts`, `audit_log` (append-only), `saved_views`, `alert_subscriptions`, `kiosk_keys` |
| Servers & agents | `servers`, `agent_credentials`, `enrollment_tokens`, `agent_commands`, `log_requests` |
| Inventory (from agents) | `server_docker_containers/_images/_networks/_volumes`, `server_systemd_units`, `server_pm2_processes`, `server_resource_metrics` |
| Checks & results | `checks`, `check_results` (partitioned), `check_result_keys`, `check_result_hourly` (rollups) |
| Incidents & alerts | `incidents`, `incident_reports`, `incident_deletion_log`, `notifications`, `notification_settings`, `status_events`, `system_alerts` |
| Operations | `maintenance_windows`, `maintenance_suppressions`, `maintenance_state`, `resource_thresholds`, `sla_settings`, `worker_health` |

How a check works: a row in `checks` (`check_type`, `config` JSON, thresholds, `enabled`, `paused_at`, `archived_at`) → results arrive in
`check_results` (`ok`/`fail`/`unknown`) → after `failure_threshold` consecutive failures the worker opens an `incidents` row →
a `notifications` row is queued per channel → recovery after `recovery_threshold` OKs. Check types: `website`, `ssl`,
`systemd_service`, `systemd_timer`, `docker_container`, `pm2_process`, `agent_heartbeat`.
Incident status: `open → acknowledged → resolved`.

Auto-provisioning: when an agent reports a healthy or broken systemd unit / container / PM2 process, a check is created for it
(never for one an admin archived — archived checks are tombstones). **Stock Linux units are excluded entirely** (`src/lib/default-units.ts`;
override with `MONITOR_IGNORE_UNITS` / `MONITOR_KEEP_UNITS`).

Data lifecycle: raw results are partitioned daily and dropped after `RETENTION_RAW_RESULTS_DAYS` (default 3 days); hourly rollups outlive them so long-range uptime survives.

---

## 6. Features (F01–F15) and later additions

F01 attention bar · F02 grouped lists · F03 "down for" durations · F04 snooze · F05 24 h uptime strips · F06 timeline · F07 server Actions menu ·
F08 TV mode · F09 alert signal · F10 saved views · F11 keyboard shortcuts · F12 theme · F13 empty/error states · F14 personal alert preferences · F15 alert preview.
Details: `docs/FEATURES_PLAN.md`. Later additions: incident reports/post-mortems, health trends (24 h strip, latency, 30-day heatmap, disk forecast),
resource hot spots, public status page, maintenance windows.

---

## 7. Auth, roles and security

- Session-cookie login (`/api/auth/login`), rate limited (5 failures per email+IP / 15 min; 30 per IP; 50 per email from unknown IPs). Passwords hashed; must-change-password flow.
- **Roles:** `admin` (everything) and `viewer` (read-only monitoring). Routes declare a **permission** and call `authorize(permission)`; they never inspect the role.
- **TV kiosk keys:** Configuration → Users → TV kiosk creates one revocable key per wall display. Opening its link once signs the TV in as a generated read-only (viewer) account for 30 days and stores the key in an httpOnly cookie; when the session ends, `/tv` renews itself from that cookie instead of showing the login page. Revoking the key disables the account and ends its sessions.
- **Agent auth:** per-server bearer credential (hashed in DB, 180-day expiry, auto-rotated). A removed/re-created server invalidates the old credential.
- **Secrets:** webhook/SMTP values are encrypted at rest (`MONITOR_ENCRYPTION_KEY`; rotation script included). Probes are SSRF-guarded (`net-guard`, `safe-fetch`).
- **Security headers/CSP** are set in `next.config.ts`. API responses are `no-store`.
- Full threat model: `docs/SECURITY.md`.

---

## 8. Agents

**Recommended: Docker-only, one command.** In the dashboard open a server's enrollment dialog (Add server, or Actions → enrollment token) and copy the
**Docker (full)** command. It clears any previous agent + saved credential, pulls `jigyasuchouhan/monitor-agent:latest` (multi-arch), and starts it with
host access so it can see **Docker, systemd and every user's PM2**, including the Restart/Logs buttons:

```
sudo docker rm -f monitor-agent 2>/dev/null; sudo docker volume rm monitor-agent-data 2>/dev/null
sudo docker run -d --pull always --name monitor-agent --restart unless-stopped \
  --pid=host --cap-add SYS_PTRACE --cap-add SYS_ADMIN --security-opt apparmor=unconfined \
  -e MONITOR_URL="https://sutra.breezestay.in" -e MONITOR_ENROLLMENT_TOKEN="<token>" -e MONITOR_SYSTEMD_VIA_NSENTER=true \
  -v /var/run/docker.sock:/var/run/docker.sock -v /:/hostfs:ro -v monitor-agent-data:/var/lib/monitor-agent \
  jigyasuchouhan/monitor-agent:latest
```

- The container is **root-equivalent on that host** (host PID namespace + `nsenter`; AppArmor must be relaxed on Ubuntu or `nsenter` fails). "Docker only" mode in the dialog drops host access (no systemd/PM2).
- Tokens are **single-use** and expire in 15 minutes. After removing and re-adding a server you need a **new token and a fresh volume** (the command above does both); the agent also re-enrolls by itself when a fresh token is in its environment and its credential is rejected.
- **Publishing the image** (this host is arm64, targets are amd64 → multi-arch build is mandatory, ~25 min emulated):
  `docker buildx build --builder multiarch --platform linux/amd64,linux/arm64 -f apps/agent/Dockerfile -t jigyasuchouhan/monitor-agent:<ver> -t jigyasuchouhan/monitor-agent:latest --push .`
  Bump `AGENT_VERSION` in `apps/agent/src/index.ts` first; the Agents page shows what each host reports.
- Alternatives: systemd install (`scripts/install-agent.sh`, `scripts/push-agent.sh user@host [--restart]`). The repo's `monitor-agent.service` allows PM2 (`ProtectHome=no` + 4 capabilities) — a deliberate trade-off.
- Resilience built in: backoff on failures, cached check list during server blips, retried report-backs, credential rotation.
- Details: `docs/RUNBOOK.md` ("Agents" sections), `docs/agent-install.md`.

---

## 9. Flower monitor (Celery)

`apps/flower-monitor/` — a small Python job run every minute by `flower-monitor-alert.timer`. It reads `config.ini` (git-ignored; credentials inside),
polls each Flower instance, checks the required workers and HTTP reachability, writes `alert_state.json`, and alerts (Teams/email) on state changes.
- **Read-only:** no SSH, no stop/start/restart. It reports; humans fix.
- **Add an instance:** add a `[section]` with `url`, `username`, `password`, `required_workers`, `environment` — it is picked up automatically within ~1 minute everywhere (monitor, worker, dashboard). No `instances =` edit needed.
- The web container reads the folder through a read-only bind mount (`FLOWER_MONITOR_DIR`).

---

## 10. Running, deploying, operating

**Local development** (Node 22 required; the host default `node` may be older):
```
npm ci
npm run dev                # http://localhost:3000
npm run typecheck && npm test && npm run lint
```
DB tests need a throwaway Postgres: set `TEST_DATABASE_URL` (see `tests/db/helpers.ts`); without it they are skipped.

**Deploy (production host):** `scripts/deploy.sh --apply` — refuses a dirty tree; runs typecheck + tests → build image `Sutra-monitor-web:<sha>` → migration status →
pre-deploy `pg_dump` → migrate → `compose up -d web worker` → waits for healthy. Code-only deploy: `SKIP_BACKUP=1 scripts/deploy.sh --apply` (the script **refuses** the skip if a migration is pending).
Rollback: `IMAGE_TAG=<previous> docker compose up -d web worker`. Deploys restart services, so only run them when intended.

**Configuration** is via environment (names only here; values live in `.env` / `.env.local`, both git-ignored):
`DB_HOST/PORT/USERNAME/PASSWORD/DATABASE`, `DB_MAX_CONNECTION`, `DB_STATEMENT_TIMEOUT_MS`, `MONITOR_ENCRYPTION_KEY`, `NEXT_PUBLIC_APP_URL`, `MONITOR_ENV_NAME`,
`MONITOR_AWS_REGIONS`, `MONITOR_TEAMS_WEBHOOK_URL`, `MONITOR_SMTP_*`, `MONITOR_POWER_AUTOMATE_URL`, `MONITOR_WORKER_INTERVAL_MS`, `MONITOR_CHECK_CONCURRENCY`,
`RETENTION_*_DAYS`, `MONITOR_AGENT_OFFLINE_TIMEOUT_MS`, `MONITOR_MAX_AUTO_CHECKS_PER_SERVER`, `MONITOR_SESSION_*`, `MONITOR_DEADMAN_URL`, `FLOWER_MONITOR_DIR`.
> **DB pool:** the web pool is `DB_MAX_CONNECTION` (now 10) and the worker's is `WORKER_DB_MAX_CONNECTION` (8). Docker Compose reads `${DB_MAX_CONNECTION}` from the **shell or `.env`** — *not* `.env.local` — so change it in `.env`, then `docker compose up -d --no-deps web`.
> Keep the total below the RDS `max_connections`.

**Backups & DR:** `scripts/backup-db.sh` (pre-deploy dumps in `~/backups`), `scripts/restore-check.sh`, `deploy/systemd/monitor-backup.*` timer (not installed yet). See `docs/RUNBOOK.md` §3–4.

**Worker loop:** every `MONITOR_WORKER_INTERVAL_MS` (5 s) it runs the check cycle; separate maintenance tasks handle partitions, retention, hourly rollups and the dead-man ping; an external sync covers AWS and Flower.

---

## 11. Conventions and gotchas (learned the hard way)

- **Never `source` an env file** (values contain `&`, `$`, `(`). Use `scripts/lib/load-env.sh` (`load_env <file>`). Never print secret values; filter logs for `password|secret|token|webhook`.
- **`<Button>` defaults to `type="button"`.** Inside a `<form>`, a submit button must say `type="submit"` — otherwise the form silently never submits (this broke login once). `tests/form-submit-buttons.test.ts` enforces it.
- **Redirects:** use `permanent: false` for anything you might reverse — browsers cache 301/308 indefinitely.
- **Stale-checks:** auto-created checks have no "source" marker; `scripts/archive-default-unit-checks.mjs` identifies them by their exact signature (config `{unit}` only, thresholds 2/2, critical).
- **Compose env:** `environment:` entries override `env_file`; interpolation comes from the shell and `.env` only (see DB pool note).
- **Docker image arch:** building on this arm64 host without buildx multi-arch publishes an arm64-only image that amd64 servers cannot pull.
- **`node_modules` must never be tracked** (a committed symlink once broke the host). `.gitignore` has both `node_modules/` and `node_modules`.
- **Don't change `flower_report`-style tooling to take actions.** Flower monitoring is read-only by decision.
- **Next.js here is non-standard** — read its bundled docs before touching framework-level code.

---

## 12. Current state and open items

- Production runs the latest `main`; migrations through **042** are applied (042 = partial index that stops the "down since" query timing out for long-failing checks).
- Servers monitored: the monitor host itself plus two on-prem staging servers (all on agent 0.4.x). Flower instances: stage1, stage4, stage6.
- **Open:** rotate credentials that were exposed during support sessions (AWS SES key and healthcheck ping URL from the Flower config, Bitbucket password) ·
  triage ~120 stale open incidents from early October · bound the "latest result per check" queries and add a session cache / single SSE poller for 20+ servers ·
  upgrade `next` to 16.4.x after testing · install the hardened nginx config, backup/watchdog timers and run a restore test · drop the old `check_results_legacy` table ·
  finish two paused features (agent-credential revoke UI, system-alerts view).

---

## 13. Other docs

| Doc | Read it for |
|---|---|
| `README.md` | Quick start |
| `docs/ARCHITECTURE.md` | Data flow, notification state machine, server lifecycle, data lifecycle, schema management |
| `docs/RUNBOOK.md` | Deploy, rollback, backup/restore, DR, "when X breaks", agent add/update |
| `docs/SECURITY.md` | Threat model, controls, key management |
| `docs/API_CONTRACT.md` | REST response envelope and endpoints |
| `docs/FEATURES_PLAN.md` | F01–F15 specs |
| `docs/IMPLEMENTATION_RECORD.md` | What the hardening effort changed and how it was verified |
| `docs/agent-install.md` | Agent installation details |
| `apps/flower-monitor/README.md` | Flower monitor install and config |
