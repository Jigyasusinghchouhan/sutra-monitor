# Deployment

Three supported paths. All use the root `Dockerfile` (Node 22 Alpine, pinned digest, non-root UID 10001, healthcheck). Two build targets: default (web + worker, same image) and `migrator` (runs `scripts/migrate.mjs` only).

| Path | Use for | Files |
|---|---|---|
| Docker Compose + Caddy | single host, automatic TLS | `docker-compose.prod.yml`, `deploy/caddy/Caddyfile`, `deploy/prod.env.example` |
| Helm | Kubernetes | `deploy/helm/sutra` |
| Legacy host compose + nginx | the original RDS setup | `docker-compose.yml`, `deploy/nginx`, `docs/RUNBOOK.md` |

## Required configuration
- `MONITOR_ENCRYPTION_KEY`: 64 hex chars (`openssl rand -hex 32`). **Escrow it off-host.** Losing it makes stored channel credentials unrecoverable.
- Database: `DATABASE_URL` (the compose/Helm paths use this). With plain `DB_*` variables the app requires the RDS CA bundle in `certs/`.
- `NEXT_PUBLIC_APP_URL`, `MONITOR_ENV_NAME`. Every variable, default and meaning: [ENVIRONMENT.md](ENVIRONMENT.md).

Health endpoints: `/api/health` (process liveness, no DB) and `/api/ready` (database plus worker freshness). Use health for liveness and ready for readiness/load balancers.

## Docker Compose (single host)
```sh
cp deploy/prod.env.example .env.prod && chmod 600 .env.prod   # fill in all values
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker compose -f docker-compose.prod.yml logs migrate        # migrations ran once, exit 0
```
Startup order: postgres (healthy) -> `migrate` one-shot (must succeed) -> web (ready) -> worker, caddy. Only Caddy publishes ports 80/443. Containers drop all capabilities, use `no-new-privileges`, and a read-only root filesystem (tmpfs for `/tmp`, `.next/cache`); Postgres keeps a writable root because the image needs it. Point DNS at the host before first start so Caddy can obtain a certificate. Compose refuses to start if `POSTGRES_PASSWORD`, `SUTRA_DOMAIN` or `MONITOR_ENCRYPTION_KEY` is unset.

**Secrets hygiene:** `.env.prod` holds real secrets and is not covered by the repo `.gitignore` (only `.env`, `.env.local`, `.env.*.local` are). Keep it outside the checkout or add it to `.git/info/exclude`; `.dockerignore` already keeps it out of images.

Upgrade: `git pull && docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build` (re-runs `migrate`). Full procedure and rollback: [UPGRADE.md](UPGRADE.md); take a backup first (BACKUP_RESTORE.md).

## Helm
```sh
docker build -t REG/sutra-monitor-web:TAG . && docker build --target migrator -t REG/sutra-monitor-migrator:TAG .
helm upgrade --install sutra deploy/helm/sutra -n sutra --create-namespace \
  --set image.repository=REG/sutra-monitor-web --set image.migratorRepository=REG/sutra-monitor-migrator --set image.tag=TAG \
  --set config.appUrl=https://monitor.example.com --set ingress.host=monitor.example.com \
  --set ingress.className=nginx --set 'ingress.annotations.cert-manager\.io/cluster-issuer=letsencrypt'
```
What it creates: web Deployment (2+ replicas, HPA, PDB, topology spread, probes), worker Deployment (1 replica, `Recreate`), migration Job (Helm hook `post-install,pre-upgrade`), Ingress with TLS, NetworkPolicies, Secret, and optionally a single-instance Postgres StatefulSet.

- **Secrets:** generated once and preserved across upgrades via `lookup`. Fetch and escrow the key right after install (printed in NOTES). Note `helm template`/`--dry-run` cannot see existing secrets, so never `kubectl apply` template output over a live release. To manage secrets yourself set `existingSecret` with keys `MONITOR_ENCRYPTION_KEY`, `DATABASE_URL` (and `POSTGRES_PASSWORD` if bundled DB).
- **Database:** the bundled StatefulSet has no replication or backups; for production set `database.bundled.enabled=false` and `database.external.url` to a managed Postgres (add `?sslmode=require`), or enable the backup CronJob (`--set backup.enabled=true`, daily `pg_dump -Fc` to a PVC, works with an external DB too; copy dumps off-cluster) per BACKUP_RESTORE.md.
- **Migrations on first install** run after the release resources are created (the bundled DB must exist first); web pods report not-ready until the Job finishes. On upgrades the Job runs before the new pods roll out.
- **NetworkPolicy** needs a CNI that enforces it; set `networkPolicy.ingressControllerNamespaceLabels` to your ingress controller namespace. Egress is open by default because monitoring checks reach arbitrary targets.
- Never raise worker replicas above 1.

## Hardening already applied
Non-root numeric UID, root-owned app files, dropped capabilities, read-only root FS, seccomp RuntimeDefault, no secrets in images (`.dockerignore` excludes `.env*`), base image pinned by digest (bump deliberately; consider Dependabot/Renovate for the digest).

## Verification status
Verified locally: `helm lint` and `helm template` pass for bundled DB, external DB, `existingSecret`, backup CronJob and restricted-egress variants; the rendered output validates with kubeconform (`-strict`, 15 resources); `docker compose -f docker-compose.prod.yml config` renders and fails fast on missing required variables; the backup, restore and restore-check scripts were run end to end against throwaway Postgres containers (real migrations applied, row counts matched). **Not** exercised: a live Kubernetes cluster (ingress, cert-manager, NetworkPolicy enforcement, hook ordering on first install, HPA), a full `docker compose up` of the production stack with real DNS/Let's Encrypt, and the full web image build.
