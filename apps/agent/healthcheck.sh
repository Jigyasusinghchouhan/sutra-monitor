#!/usr/bin/env bash
set -euo pipefail
systemctl is-active --quiet monitor-agent
test -s /var/lib/monitor-agent/credential
printf 'monitor-agent healthy\n'
