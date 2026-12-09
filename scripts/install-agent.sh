#!/usr/bin/env bash
# Installs the monitoring agent on a new Linux host (systemd). Run as root from the repo root after `npm run agent:build`.
#   MONITOR_URL=https://… MONITOR_ENROLLMENT_TOKEN=… scripts/install-agent.sh
# The enrollment token is single-use and is consumed on the agent's first successful start; it is removed from the
# env file once a credential exists (never before), so a failed first start can simply be retried.
set -euo pipefail
umask 077

MONITOR_URL="${MONITOR_URL:?Set MONITOR_URL to the monitoring dashboard URL (https://…)}"
MONITOR_TOKEN="${MONITOR_ENROLLMENT_TOKEN:?Set MONITOR_ENROLLMENT_TOKEN from the dashboard}"
[[ "$MONITOR_URL" == https://* ]] || { echo "MONITOR_URL must be https://" >&2; exit 1; }
CONFIG_DIR="/etc/monitor-agent"; DATA_DIR="/var/lib/monitor-agent"
NODE_REAL="$(readlink -f "$(command -v node)")" || { echo "Node.js 20+ is required." >&2; exit 1; }
"$NODE_REAL" -e 'if (Number(process.versions.node.split(".")[0]) < 20) process.exit(1)' || { echo "Node.js 20+ is required." >&2; exit 1; }

install -d -o root -g root -m 0755 /opt/monitor-agent /opt/monitor-agent/bin /opt/monitor-agent/dist
install -d -o root -g root -m 0700 "$CONFIG_DIR" "$DATA_DIR"
# Root-owned runtime: never execute root code from a user-writable path (e.g. ~/.nvm).
install -o root -g root -m 0755 "$NODE_REAL" /opt/monitor-agent/bin/node
for f in apps/agent/dist/*.js; do install -o root -g root -m 0644 "$f" "/opt/monitor-agent/dist/$(basename "$f")"; done

ENV_FILE="$CONFIG_DIR/monitor-agent.env"
( umask 077; cat > "$ENV_FILE" <<EOT
MONITOR_URL=$MONITOR_URL
MONITOR_ENROLLMENT_TOKEN=$MONITOR_TOKEN
MONITOR_CREDENTIAL_PATH=$DATA_DIR/credential
MONITOR_HEARTBEAT_INTERVAL_MS=${MONITOR_HEARTBEAT_INTERVAL_MS:-10000}
EOT
)
chmod 0600 "$ENV_FILE"
install -o root -g root -m 0644 apps/agent/monitor-agent.service /etc/systemd/system/monitor-agent.service
# A new enrollment token means a new server record: any credential from a previous install is dead, so start clean.
rm -f "$DATA_DIR/credential"
systemctl daemon-reload
systemctl enable monitor-agent
systemctl restart monitor-agent

for _ in $(seq 1 30); do [[ -s "$DATA_DIR/credential" ]] && break; sleep 1; done
if [[ -s "$DATA_DIR/credential" ]]; then
  sed -i '/^MONITOR_ENROLLMENT_TOKEN=/d' "$ENV_FILE"   # only after enrollment succeeded
  echo "Agent enrolled and running. Check: systemctl status monitor-agent"
else
  echo "Agent started but has not enrolled yet — check: journalctl -u monitor-agent -n 50 (token kept in $ENV_FILE for retry)" >&2
  exit 1
fi
