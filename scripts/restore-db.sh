#!/usr/bin/env bash
# Restore a pg_dump -Fc archive (from scripts/backup-db.sh) into a target database.
# DESTRUCTIVE: drops and recreates objects in the target. Stop web + worker first (see docs/BACKUP_RESTORE.md).
#   TARGET_URL=postgres://user:pass@host:5432/dbname scripts/restore-db.sh <dump> --yes
# Optional: PG_RESTORE_JOBS (default 2).
set -euo pipefail
DUMP="${1:?usage: TARGET_URL=postgres://... restore-db.sh <dump> --yes}"
CONFIRM="${2:-}"
: "${TARGET_URL:?set TARGET_URL to the database to restore INTO}"
[[ -r "$DUMP" ]] || { echo "cannot read $DUMP" >&2; exit 1; }
pg_restore --list "$DUMP" >/dev/null || { echo "archive is not readable; refusing" >&2; exit 1; }
HOSTDESC="$(printf '%s' "$TARGET_URL" | sed -E 's#^[a-z]+://[^@]*@##')"
if [[ "$CONFIRM" != "--yes" ]]; then
  echo "This will OVERWRITE data in: $HOSTDESC"; read -r -p "Type the database name to continue: " ans
  [[ "$ans" == "${HOSTDESC##*/}" ]] || { echo "aborted"; exit 1; }
fi
pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error \
  --jobs "${PG_RESTORE_JOBS:-2}" --dbname "$TARGET_URL" "$DUMP"
for t in servers checks incidents admins; do echo "rows in $t: $(psql "$TARGET_URL" -Atc "select count(*) from $t")"; done
echo "migrations recorded: $(psql "$TARGET_URL" -Atc 'select count(*) from schema_migrations' 2>/dev/null || echo n/a)"
echo "restore ok. Next: run migrations (node scripts/migrate.mjs --status) before starting web + worker."
