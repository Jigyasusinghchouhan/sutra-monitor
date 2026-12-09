# Contributing to Sutra Monitor

Thanks for helping. This project is Apache-2.0 licensed; by contributing you agree your work is released under the same license.

## Ground rules
- **Sign off every commit** (Developer Certificate of Origin): `git commit -s`. This adds `Signed-off-by: Your Name <you@example.com>` and certifies you wrote the change or have the right to submit it (https://developercertificate.org). No CLA is required.
- Be kind: see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Report security problems privately: see [SECURITY.md](SECURITY.md), never in a public issue.
- Open an issue before a large change so we can agree on the approach.

## Set up
```bash
node scripts/dev-setup.mjs --seed   # local Postgres in Docker, .env.local, migrations, optional demo data
npm run dev                          # http://localhost:3000 (slow first load; `npm run build && npm start` is faster)
```
Node 22 is the supported version. Read [docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md) first, then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Before you open a pull request
```bash
npm run typecheck && npm run lint && npm test
```
CI also enforces (see README, "Conventions that CI enforces"):
- every API route calls `authorize(...)`; every state-changing route writes an audit entry;
- schema changes are **new numbered migrations** in `db/migrations/` (never edit an applied one);
- no silent failures: an error is logged and surfaced.
Add tests for what you change. Database-backed tests skip themselves without a throwaway Postgres (see README).

## What belongs where
The open-source core (this repository) is monitoring, alerting, status pages, agents and the API. Features aimed at large organisations (SSO/SCIM, multi-tenancy, HA tooling, support) are described in [ENTERPRISE.md](ENTERPRISE.md). If you are unsure, ask in an issue.

## Pull request checklist
Small focused change, tests added, docs updated, commits signed off, no secrets or personal data in the diff.
