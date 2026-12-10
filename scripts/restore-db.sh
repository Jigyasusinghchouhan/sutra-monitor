#!/usr/bin/env bash
# Restore a pg_dump -Fc archive (from scripts/backup-db.sh) into a target database.
# DESTRUCTIVE: drops and recreates objects in the target. Stop web + worker first (see docs/BACKUP_RESTORE.md).
#   TARGET_URL=postgres://user:pass@host:5432/dbname scripts/restore-db.sh <dump> [--yes]     (needs pg_restore/psql on the host)
#   PG_CONTAINER=<name> scripts/restore-db.sh <dump> [--yes]                                   (restore through `docker exec`)
# Optional: PG_RESTORE_JOBS (default 2, URL mode only), DOCKER (default docker).
set -euo pipefail
DUMP="${1:?usage: TARGET_URL=postgres://... | PG_CONTAINER=name  restore-db.sh <dump> [--yes]}"
CONFIRM="${2:-}"
DOCKER="${DOCKER:-docker}"
[[ -r "$DUMP" ]] || { echo "cannot read $DUMP" >&2; exit 1; }

if [[ -n "${PG_CONTAINER:-}" ]]; then
  dbname="$("$DOCKER" exec "$PG_CONTAINER" sh -c 'printf %s "$POSTGRES_DB"')"
  HOSTDESC="container $PG_CONTAINER / $dbname"
  pgr() { "$DOCKER" exec -i "$PG_CONTAINER" pg_restore "$@"; }
  psq() { "$DOCKER" exec "$PG_CONTAINER" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$1"' _ "$1"; }
  pgr --list < "$DUMP" >/dev/null || { echo "archive is not readable; refusing" >&2; exit 1; }
else
  : "${TARGET_URL:?set TARGET_URL (database to restore INTO) or PG_CONTAINER}"
  pg_restore --list "$DUMP" >/dev/null || { echo "archive is not readable; refusing" >&2; exit 1; }
  HOSTDESC="$(printf '%s' "$TARGET_URL" | sed -E 's#^[a-z]+://[^@]*@##')"
  dbname="${HOSTDESC##*/}"; dbname="${dbname%%\?*}"
  psq() { psql "$TARGET_URL" -Atc "$1"; }
fi

if [[ "$CONFIRM" != "--yes" ]]; then
  echo "This will OVERWRITE data in: $HOSTDESC"; read -r -p "Type the database name to continue: " ans
  [[ "$ans" == "$dbname" ]] || { echo "aborted"; exit 1; }
fi

if [[ -n "${PG_CONTAINER:-}" ]]; then
  pgr --clean --if-exists --no-owner --no-privileges --exit-on-error -U "$("$DOCKER" exec "$PG_CONTAINER" sh -c 'printf %s "$POSTGRES_USER"')" -d "$dbname" < "$DUMP"
else
  pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error \
    --jobs "${PG_RESTORE_JOBS:-2}" --dbname "$TARGET_URL" "$DUMP"
fi
for t in servers checks incidents admins; do echo "rows in $t: $(psq "select count(*) from $t")"; done
echo "migrations recorded: $(psq 'select count(*) from schema_migrations' 2>/dev/null || echo n/a)"
echo "restore ok. Next: run migrations (node scripts/migrate.mjs --status) before starting web + worker."
