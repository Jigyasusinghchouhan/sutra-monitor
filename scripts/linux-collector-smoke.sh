#!/usr/bin/env bash
set -euo pipefail

service_unit="${1:-cron}"
timer_unit="${2:-apt-daily.timer}"
container_name="${3:-monitor-test-container}"

printf 'systemd: '
systemctl is-system-running
printf 'service %s: ' "$service_unit"
systemctl is-active "$service_unit"
printf 'timer %s: ' "$timer_unit"
systemctl is-active "$timer_unit"
systemctl show "$timer_unit" --property=NextElapseUSecRealtime --value

if ! command -v docker >/dev/null 2>&1; then
  echo 'docker: CLI not installed' >&2
  exit 2
fi
if ! docker info >/dev/null 2>&1; then
  echo 'docker: daemon unavailable' >&2
  exit 3
fi
printf 'docker %s: ' "$container_name"
docker inspect --format '{{.State.Status}}' "$container_name"
echo 'Linux collector prerequisites passed.'
