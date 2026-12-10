#!/usr/bin/env bash
# Proves a backup is RESTORABLE (an untested backup is not a backup): restores it into a throwaway Postgres container
# and checks the migration ledger + core tables. Never touches production. Needs only Docker: pg_restore/psql run
# INSIDE the throwaway container, so the client version always matches the server (a newer host pg_restore fails
# against an older server with `unrecognized configuration parameter "transaction_timeout"`).
#   scripts/restore-check.sh /path/to/monitor-XXXX.dump
# Optional: DOCKER (default docker), PG_IMAGE (default postgres:16-alpine; use the major version you run in production).
set -euo pipefail
DUMP="${1:?usage: restore-check.sh <dump file>}"
[[ -r "$DUMP" ]] || { echo "cannot read $DUMP" >&2; exit 1; }
DOCKER="${DOCKER:-docker}"; IMAGE="${PG_IMAGE:-postgres:16-alpine}"
NAME="restore-check-$$"
cleanup() { "$DOCKER" rm -f "$NAME" >/dev/null 2>&1 || true; }; trap cleanup EXIT
# No published port: nothing on the host can collide with, or reach, this container.
"$DOCKER" run -d --name "$NAME" -e POSTGRES_PASSWORD=restore -e POSTGRES_DB=restore "$IMAGE" >/dev/null
ready=0
for _ in $(seq 1 60); do
  # pg_isready can answer during the init-time temporary server; require a real query over TCP-less socket twice in a row.
  if "$DOCKER" exec "$NAME" psql -U postgres -d restore -Atc 'select 1' >/dev/null 2>&1; then ready=$((ready + 1)); else ready=0; fi
  (( ready >= 2 )) && break
  sleep 1
done
(( ready >= 2 )) || { echo "throwaway postgres did not become ready" >&2; exit 1; }
"$DOCKER" exec -i "$NAME" pg_restore --no-owner --no-privileges --exit-on-error -U postgres -d restore < "$DUMP"
q() { "$DOCKER" exec "$NAME" psql -U postgres -d restore -Atc "$1"; }
echo "migrations recorded : $(q 'select count(*) from schema_migrations' 2>/dev/null || echo 'n/a (pre-ledger dump)')"
for t in servers checks incidents notifications check_results admins; do echo "rows in $t: $(q "select count(*) from $t")"; done
echo "restore check PASSED"
