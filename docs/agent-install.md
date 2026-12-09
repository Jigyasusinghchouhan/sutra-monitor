# Installing the monitoring agent (Linux, Windows, macOS)

The agent sends outbound **HTTPS** heartbeats (host resources, OS name/version, and on Linux systemd units / PM2 / Docker inventory) and check results, and polls for restart/log requests.
It exchanges a one-time enrollment token for a credential stored privately on disk; the credential expires (180 days) and the agent rotates it automatically.

Common first step: Dashboard → server → *Enrollment token* (valid 15 minutes, single use; works for a new **or an existing** server — re-enrolling supersedes the old credential).
Primary URL is `https://monitor.example.com`. The old `https://legacy.monitor.example.com` stays an alias until agents are re-pointed (already-enrolled agents keep working unchanged).
`MONITOR_URL` must be `https://` (set `MONITOR_ALLOW_INSECURE_HTTP=true` only on a trusted lab network). All installers need Node 20+ and a built agent (`npm ci && npm run agent:build`, from the repo root).

## What each OS supports

| | Linux | Windows | macOS |
|---|---|---|---|
| CPU / memory / disk / OS version | yes | yes (disk: system drive) | yes (disk: `/`) |
| systemd units & timers | yes | n/a (reported as empty, no alert) | n/a (empty, no alert) |
| PM2 (per-user) | yes | n/a | n/a |
| Docker inventory/checks, container restart & logs | yes (if docker present) | yes if `docker` is on PATH | yes if `docker` is on PATH |
| Dashboard restart/start/stop service, PM2 restart, systemd/PM2 logs | yes | "Not supported on Windows" result | "Not supported on macOS" result |

Absent tools (no docker, no systemctl) are logged once at info level and are not treated as errors. Windows services / launchd jobs are not reported yet.

Default paths (override with `MONITOR_CREDENTIAL_PATH`, `MONITOR_DISK_PATH`):

| | Credential | Disk |
|---|---|---|
| Linux | `/var/lib/monitor-agent/credential` | `/` |
| Windows | `%ProgramData%\monitor-agent\credential` | `%SystemDrive%\` |
| macOS | `/Library/Application Support/monitor-agent/credential` (root) or `~/Library/Application Support/monitor-agent/credential` | `/` |

## Linux (systemd)

```bash
npm ci && npm run agent:build
sudo MONITOR_URL=https://monitor.example.com MONITOR_ENROLLMENT_TOKEN=<token> scripts/install-agent.sh
```
Installs a root-owned node binary and the agent into `/opt/monitor-agent`, writes a `0600` env file, installs the **hardened** unit
(`apps/agent/monitor-agent.service`), starts it, and removes the token from the env file only once enrollment succeeded.
Updating: `scripts/deploy-agent.sh` (stages files) then `sudo systemctl restart monitor-agent`.
Check: `systemctl status monitor-agent`, `journalctl -u monitor-agent -f`. The agent cannot restart itself from the dashboard (use `systemctl` on the host).

## Windows

In an **elevated** PowerShell, from the repo root:
```powershell
npm ci; npm run agent:build
.\scripts\install-agent.ps1 -MonitorUrl https://monitor.example.com -EnrollmentToken <token>
```
Installs `node.exe` + the agent to `C:\Program Files\MonitorAgent`, writes `C:\ProgramData\monitor-agent\agent.env` (ACL: SYSTEM + Administrators only), registers the hidden Scheduled Task **MonitorAgent** (runs at startup as SYSTEM, restarts on failure, wrapper also relaunches node if it exits), starts it, and removes the token from `agent.env` once the credential file exists.
Update: rebuild and re-run the installer with a fresh token. Check: `Get-ScheduledTask MonitorAgent | Get-ScheduledTaskInfo`.
Remove: `.\scripts\install-agent.ps1 -Uninstall` (deletes the install dir, config and credential).
A plain `node apps/agent/dist/index.js` run with env vars (and `MONITOR_CREDENTIAL_PATH`) keeps working without the installer.

## macOS (launchd)

```bash
npm ci && npm run agent:build
sudo MONITOR_URL=https://monitor.example.com MONITOR_ENROLLMENT_TOKEN=<token> scripts/install-agent-macos.sh
```
Installs to `/usr/local/monitor-agent`, config/credential in `/Library/Application Support/monitor-agent` (`0700`, root), LaunchDaemon `/Library/LaunchDaemons/com.monitor.agent.plist` (RunAtLoad + KeepAlive), starts it, then removes the token once enrolled. Logs: `/var/log/monitor-agent.log`.
Check: `sudo launchctl print system/com.monitor.agent`. Remove: `sudo scripts/install-agent-macos.sh --uninstall`.

> The macOS and Linux installers were written/updated on a Windows machine and have not been executed there; try them on a test host first.

## What the agent monitors per OS (agent 0.7.0+)

| Area | Linux | Windows | macOS |
|---|---|---|---|
| CPU / memory / disk / uptime | yes | yes | yes |
| Services | systemd services + timers | Windows services (`Get-Service`), check type `windows_service` | launchd jobs (`launchctl list`), check type `launchd_job` |
| Docker | yes | yes, if the `docker` CLI (Docker Desktop) is on the agent's PATH | yes, same |
| PM2 | every user with `~/.pm2` | the agent's own user only (`pm2 jlist`, via `pm2.cmd`) | the agent's own user only |
| Scheduled jobs | systemd timers + the agent user's crontab | Task Scheduler (non-Microsoft tasks) | the agent user's crontab |
| Top processes (50) | `ps` | `Get-Process` | `ps` |
| Volumes | all real mounts (`df`) | all fixed drives | all mounted volumes (`df`) |
| Listening TCP ports | `ss` (process names need root) | `Get-NetTCPConnection` | `lsof` (own processes unless root) |
| Network throughput | `/proc/net/dev` | `Get-NetAdapterStatistics` | `netstat -ib` |

Windows services, launchd jobs, processes, tasks, volumes, ports and network show on the server's **System** tab. A missing tool is logged once
(`collector_skipped`) and that section is simply left empty; it is never an error. Slow collectors (PowerShell) refresh in the background every
30-120 s. The agent running as a Windows service or launchd daemon only sees what its account can see: PM2 on other accounts is not reachable.
