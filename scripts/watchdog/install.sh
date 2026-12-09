#!/usr/bin/env bash
# Installs the watchdog. Enabling the timer starts a new, read-only checker; it does not restart any existing service.
set -euo pipefail
cd "$(dirname "$0")"
sudo install -d -m 0755 /opt/monitor-watchdog
sudo install -m 0755 monitor-watchdog.sh /opt/monitor-watchdog/monitor-watchdog.sh
sudo install -m 0644 monitor-watchdog.service /etc/systemd/system/monitor-watchdog.service
sudo install -m 0644 monitor-watchdog.timer /etc/systemd/system/monitor-watchdog.timer
if [[ ! -f /etc/monitor-watchdog.env ]]; then
  sudo install -m 0600 /dev/null /etc/monitor-watchdog.env
  echo "# WATCHDOG_WEBHOOK_URL=https://...   (Teams/Power Automate webhook; REQUIRED for the watchdog to alert anyone)" | sudo tee /etc/monitor-watchdog.env >/dev/null
  echo "Created /etc/monitor-watchdog.env — add WATCHDOG_WEBHOOK_URL there."
fi
sudo systemctl daemon-reload
sudo systemctl enable --now monitor-watchdog.timer
