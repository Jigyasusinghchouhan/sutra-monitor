#!/usr/bin/env bash
# Proves a backup is RESTORABLE (an untested backup is not a backup): restores it into a throwaway local
# Postgres container and checks the migration ledger + core tables. Never touches production.
#   scripts/restore-check.sh /path/to/monitor-XXXX.dump
set -euo pipefail
DUMP="${1:?usage: restore-check.sh <dump file>}"
DOCKER="${DOCKER:-docker}"
NAME="restore-check-$$"; PORT="${RESTORE_CHECK_PORT:-55433}"
cleanup() { $DOCKER rm -f "$NAME" >/dev/null 2>&1 || true; }; trap cleanup EXIT
$DOCKER run -d --rm --name "$NAME" -p "127.0.0.1:$PORT:5432" -e POSTGRES_PASSWORD=restore -e POSTGRES_DB=restore postgres:16-alpine >/dev/null
for _ in $(seq 1 30); do $DOCKER exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
export PGPASSWORD=restore
pg_restore --no-owner --no-privileges -h 127.0.0.1 -p "$PORT" -U postgres -d restore "$DUMP"
q() { psql -h 127.0.0.1 -p "$PORT" -U postgres -d restore -Atc "$1"; }
echo "migrations recorded : $(q 'select count(*) from schema_migrations' 2>/dev/null || echo 'n/a (pre-ledger dump)')"
for t in servers checks incidents notifications check_results admins; do echo "rows in $t: $(q "select count(*) from $t")"; done
echo "restore check PASSED"
