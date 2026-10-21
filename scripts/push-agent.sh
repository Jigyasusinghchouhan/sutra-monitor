#!/usr/bin/env bash
# Installs or updates the monitoring agent on a REMOTE Linux host over SSH. Run from the repo root on a machine that can
# reach the host. Needs Node 20+ locally (to build) and sudo on the target.
#
#   Update an existing agent (keeps its credential; no re-enrolment):
#     scripts/push-agent.sh user@host              stage the new files and daemon-reload, print what to run next
#     scripts/push-agent.sh user@host --restart    ...and restart monitor-agent (a brief heartbeat gap)
#
#   Add a NEW server (create it in the dashboard first: Servers -> Add server -> copy the enrollment token):
#     MONITOR_URL=https://sutra.breezestay.in MONITOR_ENROLLMENT_TOKEN=... scripts/push-agent.sh user@host
#
# The token travels inside the SSH stream (never on a command line) and is consumed on the agent's first start.
set -euo pipefail
cd "$(dirname "$0")/.."
HOST="${1:?usage: scripts/push-agent.sh user@host [--restart]}"
RESTART="${2:-}"
[[ -z "$RESTART" || "$RESTART" == "--restart" ]] || { echo "unknown option: $RESTART" >&2; exit 1; }
NODE_BIN="${NODE_BIN:-$(command -v node)}"
"$NODE_BIN" -e 'if (Number(process.versions.node.split(".")[0]) < 20) { console.error("node >= 20 required locally"); process.exit(1); }'
( cd apps/agent && "$NODE_BIN" ../../node_modules/.bin/tsc -p tsconfig.json )

STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/apps/agent/dist" "$STAGE/scripts"
cp apps/agent/dist/*.js "$STAGE/apps/agent/dist/"
cp apps/agent/monitor-agent.service "$STAGE/apps/agent/"
cp scripts/install-agent.sh "$STAGE/scripts/"
if [[ -n "${MONITOR_ENROLLMENT_TOKEN:-}" ]]; then
  : "${MONITOR_URL:?Set MONITOR_URL for a new install}"
  ( umask 077; printf 'MONITOR_URL=%s\nMONITOR_ENROLLMENT_TOKEN=%s\n' "$MONITOR_URL" "$MONITOR_ENROLLMENT_TOKEN" > "$STAGE/enroll.env" )
fi

# Runs on the target, as the SSH user, from the unpacked bundle ($1 = bundle dir, $2 = optional --restart).
cat > "$STAGE/remote.sh" <<'EOS'
set -euo pipefail
cd "$1"
if [[ -f enroll.env ]]; then
  MONITOR_URL="$(sed -n 's/^MONITOR_URL=//p' enroll.env)"; MONITOR_ENROLLMENT_TOKEN="$(sed -n 's/^MONITOR_ENROLLMENT_TOKEN=//p' enroll.env)"
  export MONITOR_URL MONITOR_ENROLLMENT_TOKEN
  sudo -E bash scripts/install-agent.sh
  exit 0
fi
[[ -d /opt/monitor-agent ]] || { echo "No agent installed here. For a new server set MONITOR_URL and MONITOR_ENROLLMENT_TOKEN." >&2; exit 1; }
sudo install -d -o root -g root -m 0755 /opt/monitor-agent/dist
for f in apps/agent/dist/*.js; do sudo install -o root -g root -m 0644 "$f" "/opt/monitor-agent/dist/$(basename "$f")"; done
sudo install -o root -g root -m 0644 apps/agent/monitor-agent.service /etc/systemd/system/monitor-agent.service
# the version now lives in the code; a stale override in the env file would keep reporting the old number
sudo sed -i '/^MONITOR_AGENT_VERSION=/d' /etc/monitor-agent/monitor-agent.env 2>/dev/null || true
sudo systemctl daemon-reload
if [[ "${2:-}" == "--restart" ]]; then
  sudo systemctl restart monitor-agent; sleep 5; systemctl is-active monitor-agent
else
  echo "Staged on the host. Activate with: sudo systemctl restart monitor-agent   (or re-run with --restart)"
fi
EOS

tar -C "$STAGE" -czf - . | ssh "$HOST" "d=\$(mktemp -d); trap 'rm -rf \"\$d\"' EXIT; tar -xzf - -C \"\$d\"; bash \"\$d/remote.sh\" \"\$d\" '$RESTART'"
