// Checked-in registry of the API routes that a personal API token can call. It is the single source for GET /api/openapi.json and
// docs/API.md. tests/api-registry.test.ts verifies every entry against the real route files (method exported, permission used),
// so the description cannot drift silently. Cookie-only/admin routes (users, settings, secrets, logs, commands) are intentionally absent.
import type { Permission } from "@/lib/authz";

export type ApiOperation = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** OpenAPI-style path relative to /api, e.g. "/servers/{id}". Maps to src/app/api/servers/[id]/route.ts. */
  path: string;
  permission: Permission;
  summary: string;
  tag: string;
  /** Names of query parameters the handler reads (documented as optional strings). */
  query?: string[];
  /** The handler takes a JSON request body. */
  body?: boolean;
};

const op = (method: ApiOperation["method"], path: string, permission: Permission, tag: string, summary: string, extra: Pick<ApiOperation, "query" | "body"> = {}): ApiOperation =>
  ({ method, path, permission, tag, summary, ...extra });

export const API_OPERATIONS: readonly ApiOperation[] = [
  // Servers and agents
  op("GET", "/servers", "tv:read", "Servers", "List monitored servers with health"),
  op("POST", "/servers", "servers:write", "Servers", "Create a server and its enrollment token", { body: true }),
  op("GET", "/servers/{id}", "monitoring:read", "Servers", "Get one server"),
  op("PATCH", "/servers/{id}", "servers:write", "Servers", "Update a server", { body: true }),
  op("DELETE", "/servers/{id}", "servers:write", "Servers", "Remove a server"),
  op("GET", "/servers/{id}/checks", "monitoring:read", "Servers", "Checks of a server"),
  op("GET", "/servers/{id}/history", "monitoring:read", "Servers", "Status history of a server"),
  op("GET", "/servers/{id}/host", "monitoring:read", "Servers", "Host inventory of a server"),
  op("GET", "/servers/{id}/inventory", "monitoring:read", "Servers", "Docker/systemd/PM2 inventory of a server"),
  op("GET", "/servers/{id}/metrics", "tv:read", "Servers", "Resource metrics of a server"),
  op("GET", "/servers/{id}/rollups", "monitoring:read", "Servers", "Hourly rollups (uptime, latency) of a server"),
  op("GET", "/servers/{id}/timeline", "monitoring:read", "Servers", "Event timeline of a server"),
  op("GET", "/servers/{id}/uptime-strips", "monitoring:read", "Servers", "24-hour uptime strips of a server"),
  op("GET", "/agents", "monitoring:read", "Servers", "List agents and their status"),
  // Checks
  op("GET", "/checks", "monitoring:read", "Checks", "List checks"),
  op("POST", "/checks", "checks:write", "Checks", "Create a check", { body: true }),
  op("PATCH", "/checks/{id}", "checks:write", "Checks", "Update a check", { body: true }),
  op("DELETE", "/checks/{id}", "checks:write", "Checks", "Archive a check"),
  op("GET", "/checks/{id}/results", "monitoring:read", "Checks", "Recent results of a check"),
  op("POST", "/checks/{id}/snooze", "checks:write", "Checks", "Snooze a check's alerts", { body: true }),
  op("DELETE", "/checks/{id}/snooze", "checks:write", "Checks", "Cancel a snooze"),
  op("GET", "/websites/summary", "tv:read", "Checks", "Website checks summary"),
  op("GET", "/websites/streaks", "monitoring:read", "Checks", "Website up/down streaks"),
  op("GET", "/websites/down-since", "monitoring:read", "Checks", "Websites currently down and since when"),
  // Incidents
  op("GET", "/incidents", "monitoring:read", "Incidents", "List incidents"),
  op("GET", "/incidents/{id}", "monitoring:read", "Incidents", "Get one incident"),
  op("PATCH", "/incidents/{id}", "incidents:manage", "Incidents", "Acknowledge or resolve an incident", { body: true }),
  op("DELETE", "/incidents/{id}", "incidents:manage", "Incidents", "Delete an incident"),
  op("POST", "/incidents/{id}/escalate", "incidents:manage", "Incidents", "Escalate an incident"),
  op("GET", "/incidents/{id}/updates", "monitoring:read", "Incidents", "Timeline updates of an incident"),
  op("POST", "/incidents/{id}/updates", "incidents:manage", "Incidents", "Post an incident update", { body: true }),
  op("GET", "/incidents/{id}/report", "monitoring:read", "Incidents", "Post-mortem report of an incident"),
  op("GET", "/incidents/metrics", "monitoring:read", "Incidents", "MTTA/MTTR metrics"),
  // Dashboard, uptime, maintenance, notifications, audit
  op("GET", "/dashboard/summary", "tv:read", "Dashboard", "Fleet summary"),
  op("GET", "/uptime", "monitoring:read", "Dashboard", "Uptime figures"),
  op("GET", "/events", "monitoring:read", "Dashboard", "Recent status events"),
  op("GET", "/thresholds", "monitoring:read", "Dashboard", "Resource thresholds"),
  op("GET", "/maintenance", "monitoring:read", "Maintenance", "List maintenance windows"),
  op("POST", "/maintenance", "maintenance:write", "Maintenance", "Create a maintenance window", { body: true }),
  op("PATCH", "/maintenance/{id}", "maintenance:write", "Maintenance", "Update or end a maintenance window", { body: true }),
  op("GET", "/notifications/history", "monitoring:read", "Notifications", "Notification delivery log"),
  op("GET", "/notifications/health", "monitoring:read", "Notifications", "Notification channel health"),
  op("GET", "/audit-log", "audit:read", "Audit", "Query the audit log"),
  op("GET", "/audit-log/export", "audit:read", "Audit", "Export the audit log (CSV or JSON)", { query: ["format", "from", "to"] }),
];
