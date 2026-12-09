# Installing the Linux agent

The agent sends outbound **HTTPS** heartbeats (host resources, systemd units, Docker inventory) and check results, and polls for restart/log requests.
It exchanges a one-time enrollment token for a credential stored `0600` in `/var/lib/monitor-agent/credential`; the credential expires (180 days) and the agent rotates it automatically.

1. Dashboard → server → *Enrollment token* (valid 15 minutes, single use; works for a new **or an existing** server — re-enrolling supersedes the old credential).
2. On the host, from the repo root with Node 20+:
   ```bash
   npm ci && npm run agent:build
   sudo MONITOR_URL=https://sutra.breezestay.in MONITOR_ENROLLMENT_TOKEN=<token> scripts/install-agent.sh
   Primary URL is `https://sutra.breezestay.in`. The old `https://app-infra.sutra.breezestay.in` stays an alias until agents are re-pointed (already-enrolled agents keep working unchanged).
   ```
   The script installs a root-owned node binary and the agent into `/opt/monitor-agent`, writes a `0600` env file, installs the **hardened** unit
   (`apps/agent/monitor-agent.service`), starts it, and removes the token from the env file only once enrollment succeeded.
3. Updating an existing install: `scripts/deploy-agent.sh` (stages files) then `sudo systemctl restart monitor-agent`.

Check: `systemctl status monitor-agent`, `journalctl -u monitor-agent -f`. `MONITOR_URL` must be `https://` (set `MONITOR_ALLOW_INSECURE_HTTP=true` only on a trusted lab network).
The agent cannot restart itself from the dashboard (use `systemctl` on the host).
