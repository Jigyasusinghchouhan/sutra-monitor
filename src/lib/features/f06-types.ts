// F06 — Recent changes timeline (server page). Wire types shared by the API route, the SQL layer and the UI.

export type TimelineCategory = "failure" | "recovery" | "action" | "info";

export type TimelineKind =
  | "service.failed" | "service.recovered"
  | "docker.failed" | "docker.recovered"
  | "agent.connected" | "agent.disconnected"
  | "incident.opened" | "incident.acknowledged" | "incident.auto_resolved" | "incident.resolved"
  | "restart.requested"
  | "monitoring.on" | "monitoring.off"
  | "config.changed"
  | "other";

/** One normalized timeline row, newest first in every response. `at` is an ISO-8601 timestamp. */
export type TimelineEntry = {
  id: string;
  at: string;
  kind: TimelineKind;
  category: TimelineCategory;
  title: string;
  detail: string | null;
  href?: string;
};

/** `data` of GET /api/servers/[id]/timeline. */
export type TimelineResponse = { events: TimelineEntry[]; limit: number };

export type TimelineFilter = "all" | "failures" | "recoveries" | "actions";

// ---- raw rows as selected by src/lib/features/f06-timeline-query.ts (pg returns timestamptz as Date) ----

export type RawStatusEventRow = { id: string; at: Date | string; type: string; subject: string | null; detail: string | null };

export type RawIncidentEventRow = {
  incidentId: string;
  kind: string; // incident.opened | incident.acknowledged | incident.auto_resolved | incident.resolved
  at: Date | string;
  checkName: string | null;
  severity: string | null;
  summary: string | null;
  actorEmail: string | null;
};

export type RawCommandRow = {
  id: string;
  at: Date | string;
  commandType: string;
  target: string;
  status: string;
  completedAt: Date | string | null;
  resultDetail: string | null;
  actorEmail: string | null;
};

export type RawAuditRow = {
  id: string;
  at: Date | string;
  action: string;
  targetType: string;
  targetId: string | null;
  detail: unknown;
  actorEmail: string | null;
  checkName: string | null;
};
