<div align="center">

# Sutra Monitor

**Every node, connected.** Open-source infrastructure, service and website monitoring: one dashboard for all your servers.

[![CI](https://github.com/Jigyasusinghchouhan/sutra-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/Jigyasusinghchouhan/sutra-monitor/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

</div>

Sutra Monitor watches your servers, containers, services and websites, opens incidents when something breaks, and tells the right people through the channel they actually read. Self-host it with Docker or on bare metal; your data stays in your own PostgreSQL.

## Features

| Area | What you get |
|---|---|
| **Agents** | **Node agent** for Linux, Windows, macOS and Docker (amd64, arm64, arm/v7, arm/v6, ppc64le, s390x): full host inventory. **Go agent**, one static binary for 29 OS/CPU targets (Linux on x86, ARM, MIPS, RISC-V, POWER, s390x; Windows; macOS; FreeBSD, OpenBSD, NetBSD, Solaris, illumos, AIX). See [docs/SUPPORT_MATRIX.md](docs/SUPPORT_MATRIX.md). |
| **Network devices** | Agentless ICMP ping and SNMP v1/v2c checks for routers, switches, firewalls, printers and UPS units. |
| **Services** | systemd units and timers (Linux), Windows services, launchd jobs (macOS), PM2 processes. |
| **Docker** | Containers, images, networks and volumes per host, with health and restart state. |
| **Checks** | HTTP(S), SSL expiry, domain expiry, DNS, TCP, heartbeat (cron / dead-man) and AWS instance checks. |
| **Alerting** | Email, Slack, Microsoft Teams, Google Chat, PagerDuty and webhooks, with grouping, escalation policies and maintenance windows. |
| **Incidents** | Automatic open and resolve, timeline updates, root-cause notes, SLA metrics. |
| **Status pages** | Public, per-slug status pages you control. |
| **Security** | Role-based access, TOTP MFA with QR enrollment, encrypted credentials with key rotation, append-only audit log with export, SSRF-guarded outbound requests. |

## Quick start (local)

Requirements: Node 22 and Docker (for PostgreSQL).

```bash
git clone https://github.com/Jigyasusinghchouhan/sutra-monitor.git
cd sutra-monitor
npm ci
node scripts/dev-setup.mjs --seed   # Postgres in Docker, .env.local, migrations
npm run dev                         # dashboard at http://localhost:3000
```

Run the worker (probes, incidents, notifications) in a second terminal:

```bash
npm run worker:build && node --env-file=.env.local apps/worker/dist/index.js
```

Then open **Servers, Add server**, pick the operating system and copy the install command it shows. The dialog generates the exact command for Linux, Windows, macOS or Docker. Details: [docs/agent-install.md](docs/agent-install.md).

### Agent in Docker

```bash
cd apps/agent
MONITOR_URL=https://monitor.example.com MONITOR_ENROLLMENT_TOKEN=<token> docker compose up -d
```

Docker Desktop on Windows and macOS runs containers in a Linux VM, so a container agent there monitors the VM. Use the native agent to monitor the host itself.

## Architecture

```
 agents ──HTTPS──► reverse proxy ──► web (Next.js dashboard + API) ──► PostgreSQL
 website / SSL / DNS probes ◄─────── worker (checks, incidents, notifications) ──► email / chat / webhooks
```

| Doc | Read it for |
|---|---|
| [docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md) | **Start here**: the whole project on one page |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Data flow, alert state machine, data lifecycle |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Deploy, rollback, backup and restore, troubleshooting |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, controls, secrets and key management, MFA design |
| [docs/agent-install.md](docs/agent-install.md) | Installing the agent on every operating system |
| [docs/ENTERPRISE_ROADMAP.md](docs/ENTERPRISE_ROADMAP.md) | Where the project is going |

## Develop

```bash
npm ci
npm run dev                                  # http://localhost:3000
npm run typecheck && npm run lint && npm test
npm run agent:smoke                          # real agent against a mock dashboard
```

`npm test` runs unit tests. The database-backed tests skip themselves without a throwaway Postgres:

```bash
docker run -d --rm --name monitor-test-pg -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=test -e POSTGRES_DB=monitor_test postgres:16-alpine
export DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/monitor_test DATABASE_SSL=disable TEST_DATABASE_URL=$DATABASE_URL
node scripts/migrate.mjs && npm test
```

### Conventions CI enforces

* Every API route calls `authorize("<permission>")` (viewer is read-only, admin can do everything): `tests/rbac.test.ts`.
* Every state-changing route writes an audit entry (append-only table).
* Schema changes are **new numbered migrations** in `db/migrations/`. Never edit an applied one; the runner checksums them.
* No silent failures: an error is logged and surfaced (alert, UI state, or non-zero exit), never swallowed.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Commits need a DCO sign-off (`git commit -s`). Every change lands through a pull request that needs the maintainer's approval and a green CI run; nobody can push to or merge into `main` without it ([GOVERNANCE.md](GOVERNANCE.md)). Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

* Bug or feature idea: [open an issue](https://github.com/Jigyasusinghchouhan/sutra-monitor/issues/new/choose).
* Vulnerability: **do not open a public issue.** Follow [SECURITY.md](SECURITY.md).
* Questions: see [SUPPORT.md](SUPPORT.md).

## License

Released under the [Apache License 2.0](LICENSE) (see [NOTICE](NOTICE)). Sutra Monitor is open core: everything in this repository is open source, and optional enterprise add-ons are described in [ENTERPRISE.md](ENTERPRISE.md). The name and logo are covered by [TRADEMARK.md](TRADEMARK.md).
