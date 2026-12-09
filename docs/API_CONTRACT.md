# Dashboard API contract (backend ⇄ UI)

Single sources of truth — change them first, then the code:
* `src/lib/status.ts` — every status value, its UI label and badge tone. **Nobody invents another label.**
* `src/lib/api-types.ts` — the shape of every response (`ServerDto`, `CheckDto`, `IncidentDto`, ...).
* `src/lib/api-response.ts` — the envelope `{ success, data, message }` (errors: `success:false, data:null, message`).
* `src/lib/components.ts` — categories (service / docker / process / database), issue labels, agent-state thresholds.

All paths are under `/api`. All responses use the envelope. Auth/RBAC: `monitoring:read` for GET, `servers:write` / `checks:write` for changes (viewers are read-only);
every state change writes an audit entry (`tests/rbac.test.ts` enforces both).

| Endpoint | Returns (`data`) | Status |
|---|---|---|
| `GET /servers` | `{ servers: ServerDto[] }` | implemented |
| `GET /servers/{id}` | `{ server: ServerDto }` | implemented |
| `POST /servers` | `{ server }` — body `{ displayName, hostname, hosting: "aws"\|"on_prem", awsInstanceId?, awsRegion?, environment? }` | implemented |
| `PUT /servers/{id}` (alias of PATCH) | `{ server }` | implemented (PATCH and PUT) |
| `DELETE /servers/{id}` | `{ deleted: true }` | implemented |
| `POST /servers/{id}/enrollment` | `{ token, expiresAt }` | implemented |
| `GET /servers/{id}/docker?status=` | `{ containers: DockerDto[], counts: ComponentCounts }` | implemented |
| `GET /servers/{id}/services?status=&kind=` | `{ services: ServiceDto[], counts }` (services+timers+PM2 `kind=process`) | implemented |
| `GET /servers/{id}/metrics?range=` | `MetricsDto` | implemented |
| `GET /servers/{id}/checks?...` | `{ checks: CheckDto[], summary: ChecksSummary }` (server-side filters optional; UI also filters client-side) | implemented |
| `GET /servers/{id}/configuration` | `ServerConfigurationDto` | implemented |
| `PUT /servers/{id}/configuration` | `ServerConfigurationDto` (body `ServerConfigurationUpdate`) | implemented |
| `GET /agents` | `AgentsResponse` | implemented |
| `GET /incidents` | `{ incidents: IncidentDto[] }` | implemented |
| `PATCH /incidents/{id}` | acknowledge / resolve (manual) | exists |
| `GET /notifications/history` | `{ notifications: NotificationDto[], channels: NotificationChannelStats[] }` | implemented |
| `POST /notifications/{id}/retry` | `{ queued: true }` | exists |
| `GET /dashboard/summary` | `DashboardSummaryDto` | implemented |
| `GET /stream` (SSE) · `GET /changes?since=` | `StatusEventDto` stream · `{ events, latestId }` | implemented |

Unchanged endpoints the UI may also use (old shape, no envelope): `/checks*`, `/maintenance*`, `/thresholds`, `/uptime`, `/notifications/settings|test|health`,
`/admins*`, `/audit-log`, `/auth/*`, `/pipeline`, `/servers/{id}/commands|logs*`, `/servers/{id}/components` (POST toggle), `/servers/{id}/inventory`.
The old `/docker/*`, `/systemd/units`, `/pm2`, `/aws*`, `/events` endpoints stay until the UI no longer calls them.

## Ownership (to avoid edit collisions)
* **Backend agent**: `src/app/api/**`, `src/lib/**` (except the three contract files above — extend, don't rename), `apps/worker/**`, `apps/agent/**`, `db/migrations/**`, `tests/**`.
* **UI agent**: `src/app/(dashboard)/**`, `src/components/**`, `src/app/globals.css`, `next.config.ts` (redirects only).
* Neither edits the other's files; ask the lead (main session) for contract changes.

## UI rules
Tables: search, filters, sorting, pagination, collapse/minimise, loading / empty / error states, status badges from `status.ts`.
Unhealthy servers pulse red. Near-real-time: subscribe to `/stream` (SSE) and refetch on events; fall back to polling every 5–10 s.

## Backend notes (implemented behaviour)
* **Health**: `healthStatus` = unknown while the agent is pending; unhealthy when the agent is stale/offline or any ACTIVE (enabled, not paused) non-heartbeat check's latest result is `fail`; else healthy. `healthReasons` examples: "Redis service is stopped", "Docker container Sutra-api is unhealthy", "Agent is offline (no heartbeat for 12 min)".
* **Counts**: `docker` = all containers, `services` = systemd services + timers, `processes` = PM2, `databases` = database-category containers and units (these also appear in docker/services).
* **Monitoring categories** (`servers.monitoring_config`, migration 037): switching `monitoring.<services|docker|processes|databases>` OFF disables that category's checks (flagged `checks.disabled_by_category`) and stops heartbeat auto-provisioning for it; ON re-enables exactly the checks the switch disabled. Turning a single component ON while its category is OFF returns 409. Database-looking services/containers belong to `databases`, not `services`/`docker`, for this purpose.
* **Errors** in enveloped endpoints: `{ success:false, data:null, message }` with the original HTTP status (400 validation, 401, 403, 404, 409).
* **Real-time**: `GET /stream` (SSE; `id:`/`event: status`/`data: StatusEventDto`, `: heartbeat` every 15 s, closes after 5 min so EventSource re-authorises and reconnects with `Last-Event-ID`); `GET /changes?since=<id>` (no `since` -> `{ events: [], latestId }`). Events are kept 7 days.
* Unchanged old shapes: `POST /servers/{id}/components`, `PATCH /incidents/{id}`, `/servers/{id}/inventory`.

## Seeding
For exercising the UI locally without agents. The script **refuses to run** unless `DATABASE_URL` points at `127.0.0.1`/`localhost` (and `NODE_ENV` is not production). It is idempotent: everything it creates carries the tag `demo-seed`; each run deletes and recreates exactly that data and touches nothing else.

```bash
# 1. a throwaway Postgres (never the production database)
sudo docker run -d --rm --name Sutra-demo-pg -p 127.0.0.1:55432:5432 \
  -e POSTGRES_PASSWORD=test -e POSTGRES_DB=demo pgvector/pgvector:pg16
export DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/demo DATABASE_SSL=disable

# 2. schema, then demo data
node scripts/migrate.mjs
node scripts/seed-demo-data.mjs          # re-run any time to reset the demo data

# 3. start the app against it (an admin is needed to sign in: use /api/auth/bootstrap or insert one)
npm run dev
```

What it creates (5 servers):

| Server | Hosting | Agent | Health | Notes |
|---|---|---|---|---|
| demo-aws-web-01 | AWS | connected | healthy | nginx, 4 containers (one is redis = database), PM2 apps, one disabled timer check |
| demo-aws-api-02 | AWS | connected | unhealthy | redis stopped, Sutra-api unhealthy, app.service crash-looping, PM2 mailer errored, 10 s frequency |
| demo-onprem-db-01 | On-Prem | stale (5 min) | unhealthy | postgresql, pgbouncer |
| demo-onprem-batch-01 | On-Prem | offline (3 h) | unhealthy | heartbeat incident open, stopped PM2 process |
| demo-onprem-new-01 | On-Prem | pending | unknown | never reported |

Also seeded: containers, systemd services/timers, PM2 processes, checks with recent results, open + acknowledged + auto-resolved + manually resolved incidents,
notifications in every status (sent / retrying / failed / skipped), 6 h of CPU/memory/disk trend, and recent `status_events`. Heartbeats are timestamps relative to the seed time, so
re-run the script if the "connected" server starts to look stale. To clean up: `sudo docker rm -f Sutra-demo-pg`.
