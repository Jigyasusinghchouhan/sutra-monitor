#!/usr/bin/env bash
# Logical backup of the Sutra database: pg_dump (custom format) -> verified -> rotated -> optionally copied off-host.
# Managed-Postgres automated backups / PITR remain the primary recovery mechanism (see docs/BACKUP_RESTORE.md);
# this is the independent, restorable-anywhere copy and the pre-upgrade safety net.
#
# Pick ONE source (first match wins):
#   PG_CONTAINER=<name>          dump from a running Postgres container via `docker exec` (no host pg tools, no published
#                                port needed). Compose: PG_CONTAINER=$(docker compose -f docker-compose.prod.yml ps -q postgres)
#   DATABASE_URL_OVERRIDE=<url>  any reachable Postgres (needs pg_dump/pg_restore on the host)
#   (neither)                    DB_HOST/DB_PORT/DB_USERNAME/DB_PASSWORD/DB_DATABASE from .env / .env.local, TLS verified
#                                against certs/rds-global-bundle.pem (the RDS setup)
# Other settings: BACKUP_DIR (default ~/backups)  BACKUP_KEEP (default 14)  BACKUP_S3_URI (optional, e.g. s3://bucket/sutra/)
#                 DOCKER (default docker)
set -euo pipefail
cd "$(dirname "$0")/.."
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"; KEEP="${BACKUP_KEEP:-14}"; DOCKER="${DOCKER:-docker}"
mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"; OUT="$BACKUP_DIR/monitor-$STAMP.dump"
umask 077
trap 'rm -f "$OUT.partial"' EXIT

if [[ -n "${PG_CONTAINER:-}" ]]; then
  # POSTGRES_USER / POSTGRES_DB are set inside the official image; the unix socket inside the container uses trust/peer-free local auth.
  "$DOCKER" exec "$PG_CONTAINER" sh -c 'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$OUT.partial"
  "$DOCKER" exec -i "$PG_CONTAINER" pg_restore --list < "$OUT.partial" >/dev/null   # archive must be readable end-to-end
else
  if [[ -n "${DATABASE_URL_OVERRIDE:-}" ]]; then
    TARGET=(--dbname "$DATABASE_URL_OVERRIDE")
  else
    # shellcheck source=lib/load-env.sh
    . scripts/lib/load-env.sh
    load_env .env; load_env .env.local
    : "${DB_HOST:?set DB_HOST (or use PG_CONTAINER / DATABASE_URL_OVERRIDE)}"
    : "${DB_USERNAME:?set DB_USERNAME}"; : "${DB_DATABASE:?set DB_DATABASE}"; : "${DB_PASSWORD:?set DB_PASSWORD}"
    export PGPASSWORD="$DB_PASSWORD" PGSSLMODE=verify-full PGSSLROOTCERT="$PWD/certs/rds-global-bundle.pem"
    TARGET=(-h "$DB_HOST" -p "${DB_PORT:-5432}" -U "$DB_USERNAME" -d "$DB_DATABASE")
  fi
  pg_dump -Fc "${TARGET[@]}" -f "$OUT.partial"
  pg_restore --list "$OUT.partial" >/dev/null
fi

mv "$OUT.partial" "$OUT"
size="$(wc -c < "$OUT" | tr -d ' ')"
(( size > 10000 )) || { echo "backup suspiciously small ($size bytes): $OUT" >&2; exit 1; }
echo "$STAMP $size $(sha256sum "$OUT" | cut -d' ' -f1) $(basename "$OUT")" >> "$BACKUP_DIR/backup-manifest.log"

# rotate: keep the newest $KEEP dumps
# shellcheck disable=SC2012
ls -1t "$BACKUP_DIR"/monitor-*.dump 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f --

if [[ -n "${BACKUP_S3_URI:-}" ]]; then
  aws s3 cp "$OUT" "$BACKUP_S3_URI" --only-show-errors --sse AES256
  echo "copied to $BACKUP_S3_URI"
fi
echo "backup ok: $OUT ($size bytes)"
