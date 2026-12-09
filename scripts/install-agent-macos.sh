#!/usr/bin/env bash
# Installs the monitoring agent on macOS (launchd). Run with sudo from the repo root after `npm run agent:build`:
#   sudo MONITOR_URL=https://… MONITOR_ENROLLMENT_TOKEN=… scripts/install-agent-macos.sh
#   sudo scripts/install-agent-macos.sh --uninstall
# The enrollment token is single-use; it is removed from the env file once a credential exists (never before).
# NOTE: written without a macOS test machine; review before first use.
set -euo pipefail
umask 077

LABEL="com.monitor.agent"
PLIST="/Library/LaunchDaemons/${LABEL}.plist"
INSTALL_DIR="/usr/local/monitor-agent"
DATA_DIR="/Library/Application Support/monitor-agent"
ENV_FILE="$DATA_DIR/agent.env"
CREDENTIAL="$DATA_DIR/credential"
LOG_FILE="/var/log/monitor-agent.log"

[[ "$(id -u)" -eq 0 ]] || { echo "Run with sudo (root required)." >&2; exit 1; }
[[ "$(uname -s)" == "Darwin" ]] || { echo "This installer is for macOS only." >&2; exit 1; }

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "system/$LABEL" 2>/dev/null || true
  rm -f "$PLIST" "$LOG_FILE"
  rm -rf "$INSTALL_DIR" "$DATA_DIR"
  echo "Monitor agent uninstalled."
  exit 0
fi

MONITOR_URL="${MONITOR_URL:?Set MONITOR_URL to the monitoring dashboard URL (https://…)}"
MONITOR_TOKEN="${MONITOR_ENROLLMENT_TOKEN:?Set MONITOR_ENROLLMENT_TOKEN from the dashboard}"
[[ "$MONITOR_URL" == https://* ]] || { echo "MONITOR_URL must be https://" >&2; exit 1; }
case "$MONITOR_URL$MONITOR_TOKEN" in *$'\n'*|*'"'*|*'<'*|*'&'*|*'$'*|*'`'*|*'\'*) echo "Invalid characters in MONITOR_URL / token." >&2; exit 1;; esac

# sudo often drops the user's PATH (nvm/homebrew): look in the usual places too.
NODE_BIN="$(PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" command -v node || true)"
[[ -n "$NODE_BIN" ]] || { echo "Node.js 20+ is required." >&2; exit 1; }
"$NODE_BIN" -e 'if (Number(process.versions.node.split(".")[0]) < 20) process.exit(1)' || { echo "Node.js 20+ is required." >&2; exit 1; }
[[ -f apps/agent/dist/index.js ]] || { echo "Agent not built: run 'npm run agent:build' from the repo root." >&2; exit 1; }

# Stop any previous instance; a new token means a new server record, so start from a clean credential.
launchctl bootout "system/$LABEL" 2>/dev/null || true

mkdir -p "$INSTALL_DIR/bin" "$INSTALL_DIR/dist" "$DATA_DIR"
chown -R root:wheel "$INSTALL_DIR"; chmod 0755 "$INSTALL_DIR" "$INSTALL_DIR/bin" "$INSTALL_DIR/dist"
chown root:wheel "$DATA_DIR"; chmod 0700 "$DATA_DIR"
# Root-owned runtime: never execute root code from a user-writable path.
install -o root -g wheel -m 0755 "$NODE_BIN" "$INSTALL_DIR/bin/node"
rm -f "$INSTALL_DIR"/dist/*.js
for f in apps/agent/dist/*.js; do install -o root -g wheel -m 0644 "$f" "$INSTALL_DIR/dist/$(basename "$f")"; done
rm -f "$CREDENTIAL"

# Wrapper loads the env file at every start (so token removal applies) and execs node.
cat > "$INSTALL_DIR/start-agent.sh" <<'EOT'
#!/bin/bash
set -a
# shellcheck disable=SC1091
. "/Library/Application Support/monitor-agent/agent.env"
set +a
exec /usr/local/monitor-agent/bin/node /usr/local/monitor-agent/dist/index.js
EOT
chown root:wheel "$INSTALL_DIR/start-agent.sh"; chmod 0755 "$INSTALL_DIR/start-agent.sh"

( umask 077; cat > "$ENV_FILE" <<EOT
MONITOR_URL="$MONITOR_URL"
MONITOR_ENROLLMENT_TOKEN="$MONITOR_TOKEN"
MONITOR_CREDENTIAL_PATH="$CREDENTIAL"
MONITOR_HEARTBEAT_INTERVAL_MS="${MONITOR_HEARTBEAT_INTERVAL_MS:-10000}"
EOT
)
chown root:wheel "$ENV_FILE"; chmod 0600 "$ENV_FILE"

cat > "$PLIST" <<EOT
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$INSTALL_DIR/start-agent.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>$LOG_FILE</string>
  <key>StandardErrorPath</key><string>$LOG_FILE</string>
</dict>
</plist>
EOT
chown root:wheel "$PLIST"; chmod 0644 "$PLIST"
touch "$LOG_FILE"; chmod 0600 "$LOG_FILE"

launchctl bootstrap system "$PLIST"
launchctl kickstart -k "system/$LABEL" || true

for _ in $(seq 1 30); do [[ -s "$CREDENTIAL" ]] && break; sleep 1; done
if [[ -s "$CREDENTIAL" ]]; then
  # Only after enrollment succeeded. (BSD sed: -i needs an explicit backup suffix.)
  sed -i '' '/^MONITOR_ENROLLMENT_TOKEN=/d' "$ENV_FILE"
  echo "Agent enrolled and running. Check: sudo launchctl print system/$LABEL ; tail -f $LOG_FILE"
else
  echo "Agent started but has not enrolled yet — check: tail -n 50 $LOG_FILE (token kept in $ENV_FILE for retry)" >&2
  exit 1
fi
