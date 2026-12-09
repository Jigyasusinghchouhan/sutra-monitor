#!/usr/bin/env bash
# Installs the monitoring agent on THIS host. Does not restart anything unless --restart is passed.
#   scripts/deploy-agent.sh            stage files + daemon-reload, print what to run next
#   scripts/deploy-agent.sh --restart  ...and restart monitor-agent (a brief heartbeat gap; the dashboard
#                                      will show the server stale only if it exceeds the offline timeout)
# The agent runs as root, so everything it executes must be root-owned and not writable by other users:
# node is copied into /opt/monitor-agent/bin instead of being run from a user's ~/.nvm.
set -euo pipefail
cd "$(dirname "$0")/.."
NODE_BIN="${NODE_BIN:-/usr/bin/node}"   # the host default `node` may be an old nvm version
NODE_REAL="$(readlink -f "$NODE_BIN")"
"$NODE_BIN" -e 'if (Number(process.versions.node.split(".")[0]) < 20) { console.error("node >= 20 required"); process.exit(1); }'
( cd apps/agent && "$NODE_BIN" ../../node_modules/.bin/tsc -p tsconfig.json )
sudo install -d -o root -g root -m 0755 /opt/monitor-agent /opt/monitor-agent/bin /opt/monitor-agent/dist
sudo install -d -o root -g root -m 0700 /var/lib/monitor-agent
sudo install -o root -g root -m 0755 "$NODE_REAL" /opt/monitor-agent/bin/node
for f in apps/agent/dist/*.js; do sudo install -o root -g root -m 0644 "$f" "/opt/monitor-agent/dist/$(basename "$f")"; done
sudo install -o root -g root -m 0644 apps/agent/monitor-agent.service /etc/systemd/system/monitor-agent.service
sudo systemd-analyze verify /etc/systemd/system/monitor-agent.service || true
sudo systemctl daemon-reload
if [[ "${1:-}" == "--restart" ]]; then
  sudo systemctl restart monitor-agent
  sleep 5
  systemctl is-active monitor-agent
else
  echo "Staged. Activate with:  sudo systemctl restart monitor-agent   (or re-run with --restart)"
fi
