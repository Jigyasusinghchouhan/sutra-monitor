# Sutra

> **Every node, connected.**
>
> One dashboard. All your servers. Complete infrastructure visibility.

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Open-source infrastructure, service and website monitoring, with **agents for Linux, Windows, macOS and Docker** (amd64, arm64 and more),
alerts to email, Slack, Teams, Google Chat, PagerDuty and webhooks, public status pages, incidents, an audit log and MFA.
**Quick start (local):** `node scripts/dev-setup.mjs --seed && npm run dev`, then open http://localhost:3000.
See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [docs/ENTERPRISE_ROADMAP.md](docs/ENTERPRISE_ROADMAP.md)
(open core: this code is Apache-2.0; enterprise add-ons are described in [ENTERPRISE.md](ENTERPRISE.md)).

Architecture: a Next.js dashboard + API, a background **worker** that evaluates
checks and delivers alerts, and a Linux **agent** that reports host/Docker/systemd state. Data lives in PostgreSQL (RDS).

```
 agent (root, systemd) ──HTTPS──► nginx ──► web (Next.js, :3000 loopback) ──► PostgreSQL
 website/ssl probes ◄──────────── worker (probes, incidents, notifications) ──► Teams / SMTP / Power Automate
```

| Doc | Read it for |
|---|---|
| [docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md) | **Start here**: the whole project in one page — components, pages, data model, agents, operations, gotchas |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How it works: data flow, alert state machine, data lifecycle |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Deploy, rollback, backup/restore, DR, "what to do when X breaks" |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, controls, secrets & key management, MFA design |
| [docs/IMPLEMENTATION_RECORD.md](docs/IMPLEMENTATION_RECORD.md) | What the enterprise-hardening effort changed and how it was verified |
| [docs/agent-install.md](docs/agent-install.md) | Installing the agent on a new server |

## Develop

Node 22 is required (`/usr/bin/node` on the production host; the default `node` there may be older).

```bash
npm ci
npm run dev          # http://localhost:3000 (webpack)
npm run typecheck && npm run lint && npm test
```

`npm test` runs unit tests; the database-backed tests (incidents, notifications, ingestion, auth, end-to-end)
need a throwaway Postgres and **skip themselves** without one:

```bash
docker run -d --rm --name monitor-test-pg -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=test -e POSTGRES_DB=monitor_test postgres:16-alpine
export DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/monitor_test DATABASE_SSL=disable TEST_DATABASE_URL=$DATABASE_URL
node scripts/migrate.mjs && npm test
```

## Conventions that CI enforces

* Every API route calls `authorize("<permission>")` (viewer = read-only, admin = everything) — `tests/rbac.test.ts`.
* Every state-changing route writes an audit entry (append-only table).
* Schema changes are **new numbered migrations** in `db/migrations/` (never edit an applied one; the runner checksums them).
* No silent failures: an error is logged *and* surfaced (alert, UI state, or non-zero exit) — never swallowed.
