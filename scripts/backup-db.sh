#!/usr/bin/env bash
# Logical backup of the monitor database: pg_dump (custom format) -> verified -> rotated -> optionally copied off-host.
# RDS automated backups / PITR remain the primary recovery mechanism (see docs/RUNBOOK.md); this is the
# independent, restorable-anywhere copy and the pre-change safety net.
#   BACKUP_DIR (default ~/backups)  BACKUP_KEEP (default 14)  BACKUP_S3_URI (optional, e.g. s3://bucket/monitor/)
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib/load-env.sh
load_env .env; load_env .env.local
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"; KEEP="${BACKUP_KEEP:-14}"
mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"; OUT="$BACKUP_DIR/monitor-$STAMP.dump"
SSLROOT="$PWD/certs/rds-global-bundle.pem"
export PGPASSWORD="$DB_PASSWORD"
if [[ -n "${DATABASE_URL_OVERRIDE:-}" ]]; then TARGET=(--dbname "$DATABASE_URL_OVERRIDE"); else TARGET=(-h "$DB_HOST" -p "${DB_PORT:-5432}" -U "$DB_USERNAME" -d "$DB_DATABASE"); export PGSSLMODE=verify-full PGSSLROOTCERT="$SSLROOT"; fi

umask 077
pg_dump -Fc "${TARGET[@]}" -f "$OUT.partial"
pg_restore --list "$OUT.partial" >/dev/null          # the archive must be readable end-to-end
mv "$OUT.partial" "$OUT"
size="$(stat -c %s "$OUT")"
(( size > 10000 )) || { echo "backup suspiciously small ($size bytes)"; exit 1; }
echo "$STAMP $size $(sha256sum "$OUT" | cut -d' ' -f1) $(basename "$OUT")" >> "$BACKUP_DIR/backup-manifest.log"

# rotate: keep the newest $KEEP dumps
ls -1t "$BACKUP_DIR"/monitor-*.dump 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f --

if [[ -n "${BACKUP_S3_URI:-}" ]]; then aws s3 cp "$OUT" "$BACKUP_S3_URI" --only-show-errors --sse AES256; echo "copied to $BACKUP_S3_URI"; fi
echo "backup ok: $OUT ($size bytes)"
