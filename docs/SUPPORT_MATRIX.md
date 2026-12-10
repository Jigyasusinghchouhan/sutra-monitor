# What Sutra Monitor can monitor

Three ways to monitor something, from richest to lightest:

| Method | Runs on | Needs | Gives you |
|---|---|---|---|
| **Node agent** (`apps/agent`) | Linux, Windows, macOS, Docker | Node 22 or Docker | Everything: CPU, memory, disk, network, processes, ports, volumes, services (systemd, Windows, launchd), Docker containers/images/networks/volumes, PM2, logs, restart commands |
| **Go agent** (`apps/agent-go`) | Anything Go can target (below) | Nothing: one static ~6 MB binary | CPU, memory, disk, uptime, volumes, top processes, heartbeat and alerting |
| **Agentless** (worker checks) | Anything on the network | Reachability from the worker | ICMP ping, SNMP v1/v2c, TCP, HTTP(S), SSL, DNS, domain expiry, cron heartbeats |

## Go agent: operating systems and CPUs

Pre-built binaries (`sutra-agent-<os>-<cpu>`, with `SHA256SUMS`) are attached to every release. All of these compile; the **Verified** column says what I actually ran.

| OS | CPUs | Typical devices | Verified |
|---|---|---|---|
| Linux | amd64, 386, arm64, armv7, armv6, armv5, riscv64, ppc64le, s390x, mips, mipsle, mips64, mips64le, loong64 | Servers, Raspberry Pi, OpenWrt routers, NAS, IBM POWER/Z | Ran under emulation: arm64, armv7, armv6, 386, ppc64le, s390x, riscv64 (`--version`). Full enroll + heartbeat + metrics on **linux/amd64** |
| Windows | amd64, 386, arm64 | PCs, servers, Surface/ARM | Full enroll + heartbeat + metrics on **windows/amd64** |
| macOS | amd64, arm64 | Intel and Apple Silicon Macs | Compiles only |
| FreeBSD | amd64, arm64, 386 | Servers, pfSense, OPNsense, TrueNAS | Compiles only |
| OpenBSD, NetBSD, DragonFly | amd64 (+ arm64 on OpenBSD/NetBSD) | Firewalls, servers | Compiles only |
| Solaris, illumos | amd64 | OmniOS, SmartOS | Compiles only |
| AIX | ppc64 | IBM Power systems | Compiles only |

"Compiles only" means the binary builds for that target; I have not run it on that OS. Some metrics (for example per-process memory) can be unavailable on less common OSes and are then reported as empty rather than guessed.

Install on any Unix-like system (detects OS and CPU, verifies the checksum, sets up systemd/OpenRC or a background process):

```sh
curl -fsSL https://raw.githubusercontent.com/Jigyasusinghchouhan/sutra-monitor/main/scripts/install-agent-go.sh | \
  sudo MONITOR_URL=https://monitor.example.com MONITOR_ENROLLMENT_TOKEN=<token> sh
```

Windows: download `sutra-agent-windows-amd64.exe` from the release, then run it with `MONITOR_URL` and `MONITOR_ENROLLMENT_TOKEN` set (or use the Node agent's `install-agent.ps1` to run it as a service).

## Network devices (no agent)

Routers, switches, firewalls, printers, UPS units, cameras, anything with an IP address. Add a server with OS "Network device", then add checks (Configuration, Checks):

- **Ping (ICMP)**: reachability, packet loss, latency.
- **SNMP**: any numeric or text OID (default sysUpTime), with optional min/max alert thresholds. SNMP v1/v2c; the community is stored encrypted. SNMP v3 is not supported yet.
- Private/LAN addresses need `MONITOR_ALLOW_PRIVATE_TARGETS=true` on the worker, and the worker host needs the `ping` command.

## Phones, sensors and tiny IoT

Anything that can make an HTTP request can report in with a **heartbeat check**: `curl https://monitor.example.com/api/heartbeat/<token>` from cron, a script or firmware. Missing check-ins raise an alert.

## Not supported

- SNMP v3, SNMP traps and per-interface SNMP graphs.
- Docker, systemd and PM2 inventory from the Go agent (use the Node agent on Linux for those).
- Native mobile apps (Android/iOS agents).
