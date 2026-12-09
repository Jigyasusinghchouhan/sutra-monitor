#!/usr/bin/env bash
# Host-level watchdog for the monitoring system itself. Runs from a systemd timer (every minute),
# deliberately INDEPENDENT of the app, the worker and the database: if those are broken it still alerts,
# straight to a webhook, so "monitoring stopped" can never go unnoticed.
#
# Checks: dashboard ready endpoint (database + worker freshness), web/worker container health, nginx,
# root-disk headroom. Alerts after 2 consecutive failing runs and again on recovery (no flapping spam).
#
# Config (env file /etc/monitor-watchdog.env, root 0600):
#   WATCHDOG_WEBHOOK_URL   Teams/Power Automate incoming webhook (Adaptive Card) — required to alert
#   WATCHDOG_READY_URL     default http://127.0.0.1:3000/api/ready
#   WATCHDOG_DISK_MIN_PCT  default 10 (alert when free space on / falls below)
#   WATCHDOG_BACKUP_MANIFEST  e.g. /home/ubuntu/backups/backup-manifest.log (alert if older than 36h)
set -uo pipefail

READY_URL="${WATCHDOG_READY_URL:-http://127.0.0.1:3000/api/ready}"
STATE_DIR="${WATCHDOG_STATE_DIR:-/var/lib/monitor-watchdog}"
DISK_MIN="${WATCHDOG_DISK_MIN_PCT:-10}"
WEB_C="${WATCHDOG_WEB_CONTAINER:-sutra-prod-monitor-web-1}"
WORKER_C="${WATCHDOG_WORKER_CONTAINER:-sutra-prod-monitor-worker-1}"
mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR" 2>/dev/null || true
STATE_FILE="$STATE_DIR/state"
failures=()

# 1. App readiness (database reachable AND worker completing cycles)
body="$(curl -fsS --max-time 8 "$READY_URL" 2>&1)" || { failures+=("dashboard /api/ready unreachable or not ready"); body=""; }
if [[ -n "$body" ]]; then
  [[ "$(jq -r '.ready // false' <<<"$body" 2>/dev/null)" == "true" ]] || failures+=("dashboard reports NOT ready (database or worker unhealthy): $(jq -c '.checks' <<<"$body" 2>/dev/null)")
fi

# 2. Containers
if [[ "${WATCHDOG_SKIP_DOCKER:-0}" != "1" ]]; then
  for c in "$WEB_C" "$WORKER_C"; do
    st="$(docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$c" 2>/dev/null || echo missing)"
    case "$st" in running/healthy|running/none|running/starting) ;; *) failures+=("container $c is $st");; esac
  done
  systemctl is-active --quiet nginx || failures+=("nginx is not active")
fi

# 3a. Backups are actually being taken (the manifest is touched by every successful backup)
BACKUP_MANIFEST="${WATCHDOG_BACKUP_MANIFEST:-}"
if [[ -n "$BACKUP_MANIFEST" ]]; then
  if [[ ! -f "$BACKUP_MANIFEST" ]]; then failures+=("no database backup manifest at $BACKUP_MANIFEST")
  else age_h=$(( ( $(date +%s) - $(stat -c %Y "$BACKUP_MANIFEST") ) / 3600 )); (( age_h < ${WATCHDOG_BACKUP_MAX_AGE_H:-36} )) || failures+=("last database backup is ${age_h}h old"); fi
fi

# 3. Disk headroom
free_pct="$(df --output=pcent / | tail -1 | tr -dc '0-9')"; free_pct=$((100 - ${free_pct:-0}))
(( free_pct >= DISK_MIN )) || failures+=("root disk has only ${free_pct}% free")

prev_count=0; prev_alerted=0
[[ -f "$STATE_FILE" ]] && read -r prev_count prev_alerted < "$STATE_FILE"
now_failing=${#failures[@]}

send() { # $1 title, $2 text
  logger -t monitor-watchdog -p daemon.err "$1: $2"
  [[ -n "${WATCHDOG_WEBHOOK_URL:-}" ]] || { echo "no WATCHDOG_WEBHOOK_URL set; alert only logged" >&2; return 0; }
  jq -n --arg t "$1" --arg b "$2" --arg h "$(hostname)" '{type:"AdaptiveCard","$schema":"http://adaptivecards.io/schemas/adaptive-card.json",version:"1.4",
      body:[{type:"Container",style:"attention",bleed:true,items:[{type:"TextBlock",text:$t,weight:"Bolder",size:"Small"}]},
            {type:"TextBlock",text:$b,wrap:true},{type:"FactSet",facts:[{title:"Host",value:$h}]}]}' \
  | curl -fsS --max-time 10 -H 'Content-Type: application/json' -d @- "$WATCHDOG_WEBHOOK_URL" >/dev/null || logger -t monitor-watchdog -p daemon.err "webhook delivery FAILED"
}

if (( now_failing > 0 )); then
  count=$((prev_count + 1)); alerted=$prev_alerted
  if (( count >= 2 && prev_alerted == 0 )); then
    send "MONITORING SYSTEM PROBLEM" "$(printf '%s; ' "${failures[@]}")"; alerted=1
  fi
  echo "$count $alerted" > "$STATE_FILE"
else
  (( prev_alerted == 1 )) && send "Monitoring system recovered" "All watchdog checks pass again."
  echo "0 0" > "$STATE_FILE"
fi
exit 0
