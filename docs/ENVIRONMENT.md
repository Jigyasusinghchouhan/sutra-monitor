# Environment variable reference

Verified against the source (`src/lib/db.ts`, `scripts/migrate.mjs`, `apps/worker/src/*`, `.env.example`). "Web" = Next.js server, "Worker" = `apps/worker`, "Migrate" = `scripts/migrate.mjs`. Compose reads these from `.env.prod` (template: `deploy/prod.env.example`); Helm sets them via `config.*`, `secrets.*` and `config.extraEnv` / `secrets.extra`.

## Required

| Variable | Used by | Notes |
|---|---|---|
| `MONITOR_ENCRYPTION_KEY` | web, worker | Exactly 64 hex chars. `openssl rand -hex 32`. Encrypts stored channel credentials and signs report/dashboard links. Escrow off-host; a DB restore without it loses those credentials. Compose refuses to start if it is unset; Helm generates one on first install and keeps it. |
| `DATABASE_URL` | web, worker, migrate | `postgres://user:pass@host:5432/db`. Takes precedence over `DB_*`. TLS follows the URL (`?sslmode=require`). Compose and Helm build it for you (bundled DB) or take `database.external.url`. Must be a **direct** connection (session mode), not a transaction pooler, because worker and migrator hold advisory locks. |
| `NEXT_PUBLIC_APP_URL` | web, worker | Public base URL (`https://monitor.example.com`), used in links and e-mails. Compose derives it from `SUTRA_DOMAIN`; Helm from `config.appUrl`. |
| `POSTGRES_PASSWORD` | compose, bundled Postgres | `openssl rand -hex 24`. Helm generates and keeps one when `database.bundled.password` is empty. |
| `SUTRA_DOMAIN` | compose, Caddy | Hostname Caddy obtains a certificate for. |

Without `DATABASE_URL` the app falls back to `DB_HOST`, `DB_PORT` (5432), `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE` and then **requires `certs/rds-global-bundle.pem`** (the RDS CA) in production, otherwise it refuses to start unless `DB_ALLOW_UNVERIFIED_TLS=true`. The compose/Helm paths use `DATABASE_URL`, so this does not apply there.

## Database and process tuning

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_SSL` | (unset) | Only read by `migrate.mjs`: `disable` turns TLS off for the bundled/in-cluster Postgres. The app itself relies on the URL. |
| `DB_MAX_CONNECTION` | 5 (compose sets 10 web / 8 worker) | Pool size per process. Total = web replicas x this + worker + admin; keep under 80% of Postgres `max_connections` (docs/HA.md). |
| `DB_STATEMENT_TIMEOUT_MS` | 15000 | Per-statement timeout. |
| `DB_ALLOW_UNVERIFIED_TLS` | (unset) | `true` lets the `DB_*` path connect without the RDS CA bundle. Use only knowingly. |
| `MONITOR_WORKER_INTERVAL_MS` | 5000 | Worker cycle. |
| `MONITOR_CHECK_CONCURRENCY` | 4 | Parallel checks in the single worker. Raise with CPU. |
| `MONITOR_EXTERNAL_SYNC_INTERVAL_MS` | 60000 | External integrations sync. |
| `WORKER_LIVENESS_FILE` | `/tmp/worker-alive` | File touched each healthy cycle; the container/pod liveness probe reads it. |
| `MONITOR_ENV_NAME` | `production` (compose/Helm) | Label shown in the UI. |

## Security and access

| Variable | Default | Notes |
|---|---|---|
| `MONITOR_BOOTSTRAP_TOKEN` | unset (endpoint returns 404) | Set only while creating the first admin via `/api/auth/bootstrap`, then remove. |
| `MONITOR_ALLOWED_EMAIL_DOMAIN` | unset | Restrict accounts to one e-mail domain. |
| `MONITOR_ALLOW_PRIVATE_TARGETS` | unset | SSRF escape hatch. Leave unset. |
| `MONITOR_ALLOW_INTERNAL_NETWORKS` | unset | `true` allows checks against RFC1918 targets (loopback and cloud metadata stay blocked). Needed to monitor internal sites. |
| `MONITOR_SESSION_IDLE_MINUTES` / `MONITOR_SESSION_ABSOLUTE_HOURS` | 720 / 168 | Session lifetimes. |
| `MONITOR_AGENT_CREDENTIAL_DAYS` | 180 | Agent credential validity. |
| `MONITOR_AGENT_OFFLINE_TIMEOUT_MS` | 90000 | When an agent counts as offline. |
| `MONITOR_VAPID_PUBLIC_KEY` / `MONITOR_VAPID_PRIVATE_KEY` / `MONITOR_VAPID_SUBJECT` | unset | Web Push. `node scripts/generate-vapid-keys.mjs`. |

## Notifications and integrations (all optional)

`MONITOR_SMTP_HOST`, `MONITOR_SMTP_PORT` (587), `MONITOR_SMTP_SECURE` (`true` for implicit TLS), `MONITOR_SMTP_USER`, `MONITOR_SMTP_PASSWORD`, `MONITOR_SMTP_FROM`, `MONITOR_SMTP_TO` (default recipients), `MONITOR_TEAMS_WEBHOOK_URL`, `MONITOR_POWER_AUTOMATE_URL`, `MONITOR_PAGERDUTY_EVENTS_URL`, `MONITOR_DEADMAN_URL` (external dead-man's-switch ping), `MONITOR_AWS_REGIONS` (comma list, AWS sync), standard `AWS_*` credentials for AWS sync and S3, `MONITOR_K8S_GRACE_SEC` (120).

Treat every URL or password above as a secret: in Helm put them in `secrets.extra` or your `existingSecret`, not in `config.extraEnv`.

## Limits and retention

`RETENTION_RAW_RESULTS_DAYS` (3), `METRICS_RETENTION_DAYS` (14), `MONITOR_MAX_AUTO_CHECKS_PER_SERVER` (500), `MONITOR_MAINTENANCE_OPEN_ENDED_MAX_HOURS` (24), `MONITOR_SUBSCRIBER_FANOUT_WINDOW_MINUTES` (120), `MONITOR_PIPELINE_WORKER_STALE_SEC` (120), `MONITOR_STREAM_POLL_MS` (2000), `MONITOR_STREAM_MAX_MS` (300000).

## Public site

`SITE_OPERATOR_NAME`, `SITE_CONTACT_EMAIL`, `CONTACT_SMTP_URL` (the contact form returns 503 unless both of these two are set), `SITE_SECURITY_EMAIL`, `SITE_PRIVACY_EMAIL`, `SITE_REPO_URL`, `SITE_LICENSE_URL`, `SITE_CONTRIBUTING_URL`, `SITE_ISSUES_URL`. See `.env.example`.

## Compose-only and Helm-only

Compose: `IMAGE_TAG` (default `local`), `WORKER_DB_MAX_CONNECTION`, `POSTGRES_USER`, `POSTGRES_DB`. Helm: see the commented `deploy/helm/sutra/values.yaml`; extra plain variables go in `config.extraEnv`, extra secrets in `secrets.extra`.

## Generating secrets

```sh
openssl rand -hex 32     # MONITOR_ENCRYPTION_KEY (64 hex chars)
openssl rand -hex 24     # POSTGRES_PASSWORD
node scripts/generate-vapid-keys.mjs
```
Never commit real values. `.env.prod` must stay out of git (see "Secrets hygiene" in DEPLOYMENT.md).
