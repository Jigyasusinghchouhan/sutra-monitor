#!/bin/sh
# Universal installer for the Sutra Go agent: any Linux/BSD/Unix/macOS on any CPU, no Node or Docker needed.
#   MONITOR_URL=https://monitor.example.com MONITOR_ENROLLMENT_TOKEN=<token> sh install-agent-go.sh
# Downloads the right static binary for this machine from the release, verifies its SHA-256, installs it to
# /usr/local/bin and starts it (systemd, OpenRC, rc.d, SMF or a plain background process, whichever exists).
set -eu
: "${MONITOR_URL:?Set MONITOR_URL}"; : "${MONITOR_ENROLLMENT_TOKEN:?Set MONITOR_ENROLLMENT_TOKEN}"
BASE="${SUTRA_RELEASE_URL:-https://github.com/Jigyasusinghchouhan/sutra-monitor/releases/latest/download}"
os=$(uname -s | tr '[:upper:]' '[:lower:]'); m=$(uname -m)
case "$os" in sunos) os=solaris; uname -v | grep -qi illumos && os=illumos ;; esac
case "$m" in
  x86_64|amd64) arch=amd64;; i?86) arch=386;; aarch64|arm64) arch=arm64;;
  armv7*|armv8l) arch=armv7;; armv6*) arch=armv6;; armv5*|arm) arch=armv5;;
  riscv64) arch=riscv64;; ppc64le) arch=ppc64le;; s390x) arch=s390x;; ppc64|powerpc64) arch=ppc64;;
  mips64el) arch=mips64le;; mips64) arch=mips64;; mipsel) arch=mipsle;; mips) arch=mips;; loongarch64) arch=loong64;;
  *) echo "Unsupported CPU: $m" >&2; exit 1;;
esac
name="sutra-agent-$os-$arch"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
dl() { if command -v curl >/dev/null; then curl -fsSL "$1" -o "$2"; else wget -q "$1" -O "$2"; fi; }
dl "$BASE/$name" "$tmp/$name"; dl "$BASE/SHA256SUMS" "$tmp/SHA256SUMS"
want=$(grep " $name\$" "$tmp/SHA256SUMS" | cut -d' ' -f1)
have=$( (sha256sum "$tmp/$name" 2>/dev/null || shasum -a 256 "$tmp/$name" 2>/dev/null || sha256 -q "$tmp/$name" 2>/dev/null || digest -a sha256 "$tmp/$name") | cut -d' ' -f1)
[ -n "$want" ] && [ "$want" = "$have" ] || { echo "Checksum mismatch for $name; refusing to install." >&2; exit 1; }
install -m 0755 "$tmp/$name" /usr/local/bin/sutra-agent
mkdir -p /etc/sutra-agent && umask 077 && cat > /etc/sutra-agent/env <<ENV
MONITOR_URL=$MONITOR_URL
MONITOR_ENROLLMENT_TOKEN=$MONITOR_ENROLLMENT_TOKEN
ENV
if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ]; then
  cat > /etc/systemd/system/sutra-agent.service <<UNIT
[Unit]
Description=Sutra Monitor agent
After=network-online.target
[Service]
EnvironmentFile=/etc/sutra-agent/env
ExecStart=/usr/local/bin/sutra-agent
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload && systemctl enable --now sutra-agent
elif [ -d /etc/init.d ] && command -v rc-update >/dev/null 2>&1; then
  printf '#!/sbin/openrc-run\ncommand=/usr/local/bin/sutra-agent\ncommand_background=true\npidfile=/run/sutra-agent.pid\nstart_pre() { set -a; . /etc/sutra-agent/env; set +a; export MONITOR_URL MONITOR_ENROLLMENT_TOKEN; }\n' > /etc/init.d/sutra-agent
  chmod +x /etc/init.d/sutra-agent; rc-update add sutra-agent default; rc-service sutra-agent start
elif [ -d /etc/rc.d ] || [ -d /usr/local/etc/rc.d ]; then
  echo "BSD detected: run it under daemon(8) or add an rc.d script; starting now in the background."
  (set -a; . /etc/sutra-agent/env; set +a; nohup /usr/local/bin/sutra-agent >/var/log/sutra-agent.log 2>&1 &)
else
  (set -a; . /etc/sutra-agent/env; set +a; nohup /usr/local/bin/sutra-agent >/var/log/sutra-agent.log 2>&1 &)
  echo "Started in the background. Add /usr/local/bin/sutra-agent to your init system to survive reboots."
fi
echo "Sutra agent installed: $name"
