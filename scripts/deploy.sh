#!/usr/bin/env bash
# Build, verify, migrate and roll out web + worker with an immutable image tag (the git commit).
#   scripts/deploy.sh            dry run: tests + image build + migration status. Changes nothing running.
#   SKIP_BACKUP=1 scripts/deploy.sh --apply   skip the pre-deploy pg_dump (refused when migrations are pending).
#   scripts/deploy.sh --apply    also: back up the DB, apply migrations, recreate web + worker, wait for health
# Prerequisites (see docs/RUNBOOK.md §1): the DB has a migration ledger (--baseline-through done once) and
# check_results has been partitioned (scripts/partition-check-results.mjs) BEFORE the new worker goes live.
# Rollback:  IMAGE_TAG=<previous tag from $BACKUP_DIR/deploy-history.log> docker compose up -d web worker
# Nothing here touches the monitoring agent or any other service.
set -euo pipefail
cd "$(dirname "$0")/.."
APPLY=false; [[ "${1:-}" == "--apply" ]] && APPLY=true
NODE="${NODE_BIN:-/usr/bin/node}"                       # the host default `node` may be an old nvm version
if [[ -z "${DOCKER:-}" ]]; then if docker info >/dev/null 2>&1; then DOCKER="docker"; else DOCKER="sudo docker"; fi; fi

if [[ -n "$(git status --porcelain)" && "${ALLOW_DIRTY:-}" != "1" ]]; then
  echo "Working tree has uncommitted changes — refusing to build an untraceable image (ALLOW_DIRTY=1 overrides, tag will say -dirty)."; exit 1
fi
export IMAGE_TAG="$(git rev-parse --short=12 HEAD)"; [[ -n "$(git status --porcelain)" ]] && IMAGE_TAG="$IMAGE_TAG-dirty"
echo "== image tag: $IMAGE_TAG"
# sudo drops the environment: hand the tag to docker explicitly so the image is really tagged with the commit.
[[ "$DOCKER" == sudo* ]] && DOCKER="sudo env IMAGE_TAG=$IMAGE_TAG docker"

echo "== typecheck + tests"
for p in tsconfig.json apps/worker/tsconfig.json apps/agent/tsconfig.json; do "$NODE" node_modules/.bin/tsc --noEmit -p "$p" --incremental false; done
"$NODE" node_modules/.bin/vitest run

echo "== build"
$DOCKER compose build web

. scripts/lib/load-env.sh
load_env .env
# .env.local wins for the containers (env_file); warn if the two files disagree on the database, since the migrations
# below use the same merged view and a mismatch would migrate a different database than the one the containers use.
for k in DB_HOST DB_PORT DB_USERNAME DB_DATABASE; do
  a="$(grep -E "^$k=" .env 2>/dev/null | tail -1 | cut -d= -f2- || true)"; b="$(grep -E "^$k=" .env.local 2>/dev/null | tail -1 | cut -d= -f2- || true)"
  [[ -z "$a" || -z "$b" || "$a" == "$b" ]] || { echo "ERROR: $k differs between .env and .env.local — resolve before deploying"; exit 1; }
done
load_env .env.local

echo "== migration status"
MIGRATION_STATUS="$("$NODE" scripts/migrate.mjs --status)" || { echo "$MIGRATION_STATUS"; echo "(no ledger yet or drift — see message above)"; $APPLY && exit 1; }
echo "$MIGRATION_STATUS"

echo "== partition cutover gate"
PSQL_ENV=(PGPASSWORD="$DB_PASSWORD" PGSSLMODE=verify-full PGSSLROOTCERT=certs/rds-global-bundle.pem)
partitioned="$(env "${PSQL_ENV[@]}" psql -h "$DB_HOST" -p "${DB_PORT:-5432}" -U "$DB_USERNAME" -d "$DB_DATABASE" -Atc "select coalesce((select value from maintenance_state where name='check_results_partitioned'),'false')" 2>/dev/null || echo unknown)"
echo "check_results partitioned: $partitioned"
if [[ "$partitioned" != "true" && "${ALLOW_UNPARTITIONED:-}" != "1" ]]; then
  echo "The new worker's rollups would scan the whole unpartitioned results table every minute. Run scripts/partition-check-results.mjs first (ALLOW_UNPARTITIONED=1 overrides)."
  $APPLY && exit 1
fi

if ! $APPLY; then echo "Dry run complete. Re-run with --apply to deploy."; exit 0; fi

BACKUP_DIR="${BACKUP_DIR:-/home/ubuntu/backups}"; mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
# SKIP_BACKUP=1 skips the pre-deploy pg_dump, but only for code-only deploys: with pending migrations the backup is mandatory.
if [[ "${SKIP_BACKUP:-}" == "1" ]]; then
  if grep -q '^PENDING' <<<"$MIGRATION_STATUS"; then echo "ERROR: SKIP_BACKUP=1 refused — migrations are pending, a backup is required."; exit 1; fi
  echo "== backup skipped (SKIP_BACKUP=1, no pending migrations)"
else
  echo "== backup -> $BACKUP_DIR/pre-deploy-$STAMP.dump"
  env "${PSQL_ENV[@]}" pg_dump -Fc -h "$DB_HOST" -p "${DB_PORT:-5432}" -U "$DB_USERNAME" -d "$DB_DATABASE" -f "$BACKUP_DIR/pre-deploy-$STAMP.dump"
  chmod 600 "$BACKUP_DIR/pre-deploy-$STAMP.dump"
fi

echo "== migrate"
"$NODE" scripts/migrate.mjs

# Keep the currently running image addressable for rollback (first deploy: the pre-hardening image has no sutra-monitor-web tag).
PREVIOUS="$($DOCKER inspect --format '{{.Config.Image}}' sutra-prod-monitor-web-1 2>/dev/null || echo none)"
if [[ "$PREVIOUS" != none && "$PREVIOUS" != sutra-monitor-web:* ]]; then $DOCKER tag "$PREVIOUS" "sutra-monitor-web:pre-hardening" && PREVIOUS="sutra-monitor-web:pre-hardening"; fi
echo "$STAMP deploy $IMAGE_TAG (previous: $PREVIOUS)" >> "$BACKUP_DIR/deploy-history.log"

echo "== roll out web + worker"
$DOCKER compose up -d web worker

echo "== waiting for health (up to 150s)"
for _ in $(seq 1 30); do
  sleep 5
  w="$($DOCKER inspect -f '{{.State.Health.Status}}' sutra-prod-monitor-web-1 2>/dev/null || echo none)"
  k="$($DOCKER inspect -f '{{.State.Health.Status}}' sutra-prod-monitor-worker-1 2>/dev/null || echo none)"
  [[ "$w" == healthy && "$k" == healthy ]] && { echo "web=$w worker=$k — deploy OK ($IMAGE_TAG)"; exit 0; }
done
echo "DEPLOY NOT HEALTHY (web=$w worker=$k). Roll back with:  IMAGE_TAG=${PREVIOUS#sutra-monitor-web:} $DOCKER compose up -d web worker" >&2
exit 1
