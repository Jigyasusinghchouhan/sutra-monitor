// F06 — pure mapping / filtering for the server "Recent changes" timeline. No database or React imports, so it is
// shared by the API (f06-timeline-query.ts), the panel, and unit tests (tests/f06-timeline.test.ts).
import type {
  RawAuditRow, RawCommandRow, RawIncidentEventRow, RawStatusEventRow,
  TimelineCategory, TimelineEntry, TimelineFilter, TimelineKind,
} from "./f06-types";

export const TIMELINE_DEFAULT_LIMIT = 50;
export const TIMELINE_MAX_LIMIT = 200;

/** `?limit=` → integer in 1..200; missing or unparsable → 50. */
export function clampTimelineLimit(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw.trim() === "") return TIMELINE_DEFAULT_LIMIT;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return TIMELINE_DEFAULT_LIMIT;
  return Math.min(TIMELINE_MAX_LIMIT, Math.max(1, n));
}

/** Date | string → ISO string; null when it is not a valid time. */
export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const clip = (s: string | null | undefined, max = 300): string | null => {
  if (s === null || s === undefined) return null;
  const t = String(s).trim();
  if (!t) return null;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const joinDetail = (...parts: Array<string | null | undefined | false>): string | null => {
  const kept = parts.filter((p): p is string => typeof p === "string" && p.trim() !== "");
  return kept.length ? kept.join(" · ") : null;
};
const by = (email: string | null | undefined) => (email ? `by ${email}` : null);

// ---- status_events (service / docker / agent) ----

const STATUS_EVENT_MAP: Record<string, { kind: TimelineKind; category: TimelineCategory; title: string }> = {
  "service.failed": { kind: "service.failed", category: "failure", title: "Service failed" },
  "service.recovered": { kind: "service.recovered", category: "recovery", title: "Service recovered" },
  "docker.failed": { kind: "docker.failed", category: "failure", title: "Container failed" },
  "docker.recovered": { kind: "docker.recovered", category: "recovery", title: "Container recovered" },
  "agent.disconnected": { kind: "agent.disconnected", category: "failure", title: "Agent disconnected" },
  "agent.connected": { kind: "agent.connected", category: "recovery", title: "Agent connected" },
};

/** status_events types the timeline reads (incident.* come from the incidents table instead, which outlives the 7-day feed). */
export const TIMELINE_STATUS_EVENT_TYPES = Object.keys(STATUS_EVENT_MAP);

export function mapStatusEvent(row: RawStatusEventRow): TimelineEntry | null {
  const at = toIso(row.at);
  if (!at) return null;
  const known = STATUS_EVENT_MAP[row.type];
  const subject = clip(row.subject, 160);
  if (!known) {
    return { id: `se-${row.id}`, at, kind: "other", category: "info", title: subject ?? row.type, detail: clip(row.detail) };
  }
  // The first heartbeat of a new agent is not a recovery from anything.
  const category: TimelineCategory = row.type === "agent.connected" && row.detail === "First heartbeat received" ? "info" : known.category;
  const isAgent = row.type.startsWith("agent.");
  return {
    id: `se-${row.id}`,
    at,
    kind: known.kind,
    category,
    // Agent events carry the server name as subject, which is redundant on the server page.
    title: isAgent || !subject ? known.title : `${known.title}: ${subject}`,
    detail: clip(row.detail),
  };
}

// ---- incidents (opened / acknowledged / auto-resolved / resolved) ----

const INCIDENT_MAP: Record<string, { kind: TimelineKind; category: TimelineCategory; title: string }> = {
  "incident.opened": { kind: "incident.opened", category: "failure", title: "Incident opened" },
  "incident.acknowledged": { kind: "incident.acknowledged", category: "action", title: "Incident acknowledged" },
  "incident.auto_resolved": { kind: "incident.auto_resolved", category: "recovery", title: "Incident auto-resolved" },
  "incident.resolved": { kind: "incident.resolved", category: "recovery", title: "Incident resolved" },
};

export function mapIncidentEvent(row: RawIncidentEventRow): TimelineEntry | null {
  const at = toIso(row.at);
  const known = INCIDENT_MAP[row.kind];
  if (!at || !known) return null;
  const name = clip(row.checkName, 160);
  const detail = row.kind === "incident.opened"
    ? joinDetail(row.severity ? `${row.severity.charAt(0).toUpperCase()}${row.severity.slice(1)}` : null, clip(row.summary))
    : row.kind === "incident.auto_resolved" ? "Check recovered" : by(row.actorEmail);
  return {
    id: `inc-${row.incidentId}-${row.kind.slice("incident.".length)}`,
    at,
    kind: known.kind,
    category: known.category,
    title: name ? `${known.title}: ${name}` : known.title,
    detail,
    href: `/incidents/${row.incidentId}`,
  };
}

// ---- agent_commands (restart requests) ----

const COMMAND_LABEL: Record<string, string> = { restart_service: "service", restart_container: "container", restart_pm2: "PM2 process" };
const COMMAND_STATUS_LABEL: Record<string, string> = { pending: "Pending", in_progress: "In progress", done: "Done", failed: "Failed" };

export function mapCommand(row: RawCommandRow): TimelineEntry | null {
  const at = toIso(row.at);
  if (!at) return null;
  const what = COMMAND_LABEL[row.commandType] ?? "component";
  // restart_pm2 targets are "owner:name"; show the process name and keep the owner as a hint.
  let target = row.target;
  let owner: string | null = null;
  if (row.commandType === "restart_pm2") {
    const i = row.target.indexOf(":");
    if (i > 0) { owner = row.target.slice(0, i); target = row.target.slice(i + 1); }
  }
  return {
    id: `cmd-${row.id}`,
    at,
    kind: "restart.requested",
    category: "action",
    title: `Restart requested: ${clip(target, 160) ?? "?"}`,
    detail: joinDetail(
      owner ? `${what} (user ${owner})` : what,
      COMMAND_STATUS_LABEL[row.status] ?? row.status,
      by(row.actorEmail),
      clip(row.resultDetail, 200),
    ),
  };
}

// ---- audit_log (monitoring toggles, configuration and check changes) ----

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const humanize = (s: string) => s.replace(/[_.]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

/** The component name inside a component-monitoring audit detail ({ kind, unit|container|name|…: name, owner? }). Never echoes `ip`. */
export function componentNameFromDetail(detail: unknown): string | null {
  if (!isRecord(detail)) return null;
  for (const [k, v] of Object.entries(detail)) {
    if (k === "kind" || k === "owner" || k === "ip" || k === "monitor") continue;
    if (typeof v === "string" && v) return v;
  }
  return null;
}

function configurationSummary(detail: unknown): string | null {
  if (!isRecord(detail)) return null;
  const parts: string[] = [];
  const fields = strings(detail.fieldsChanged);
  if (fields.length) parts.push(`Changed ${fields.map(humanize).join(", ")}`);
  if (isRecord(detail.monitoring)) {
    for (const [key, value] of Object.entries(detail.monitoring)) {
      const on = isRecord(value) ? value.on === true : value === true;
      parts.push(`${humanize(key)} monitoring ${on ? "on" : "off"}`);
    }
  }
  if (Array.isArray(detail.components)) {
    const comps = detail.components.filter(isRecord);
    if (comps.length === 1) {
      const c = comps[0];
      parts.push(`Monitoring ${c.monitor === true ? "on" : "off"}: ${componentNameFromDetail(c) ?? "component"}`);
    } else if (comps.length > 1) {
      const on = comps.filter((c) => c.monitor === true).length;
      parts.push(`${comps.length} components toggled (${on} on, ${comps.length - on} off)`);
    }
  }
  return parts.length ? parts.join("; ") : null;
}

export function mapAudit(row: RawAuditRow, serverId: string): TimelineEntry | null {
  const at = toIso(row.at);
  if (!at) return null;
  const d: Record<string, unknown> = isRecord(row.detail) ? row.detail : {};
  const actor = by(row.actorEmail);
  const id = `audit-${row.id}`;
  const configHref = `/servers/${serverId}?tab=configuration`;
  const checkHref = row.targetType === "check" && row.targetId ? `/checks/${row.targetId}` : undefined;
  const checkName = clip(row.checkName ?? (typeof d.name === "string" ? d.name : null), 160);

  switch (row.action) {
    case "component.monitor_on":
    case "component.monitor_off": {
      const on = row.action === "component.monitor_on";
      const name = clip(componentNameFromDetail(d), 160);
      return { id, at, kind: on ? "monitoring.on" : "monitoring.off", category: "action", title: `Monitoring turned ${on ? "on" : "off"}${name ? `: ${name}` : ""}`, detail: joinDetail(typeof d.kind === "string" ? d.kind : null, actor), href: configHref };
    }
    case "server.configuration_update":
      return { id, at, kind: "config.changed", category: "action", title: "Configuration changed", detail: joinDetail(clip(configurationSummary(d)), actor), href: configHref };
    case "server.update":
      return { id, at, kind: "config.changed", category: "action", title: "Server details updated", detail: joinDetail(strings(d.fieldsChanged).length ? `Changed ${strings(d.fieldsChanged).map(humanize).join(", ")}` : null, actor), href: configHref };
    case "server.create":
      return { id, at, kind: "config.changed", category: "info", title: "Server added", detail: actor };
    case "server.enrollment_token":
      return { id, at, kind: "config.changed", category: "action", title: "Enrollment token issued", detail: actor };
    case "server.credentials_revoked":
      return { id, at, kind: "config.changed", category: "action", title: "Agent credentials revoked", detail: actor };
    case "check.create":
      return { id, at, kind: "config.changed", category: "action", title: `Check created${checkName ? `: ${checkName}` : ""}`, detail: joinDetail(typeof d.checkType === "string" ? humanize(d.checkType) : null, actor), href: checkHref };
    case "check.update":
      return { id, at, kind: "config.changed", category: "action", title: `Check updated${checkName ? `: ${checkName}` : ""}`, detail: joinDetail(strings(d.fieldsChanged).length ? `Changed ${strings(d.fieldsChanged).map(humanize).join(", ")}` : null, actor), href: checkHref };
    case "check.delete":
      return { id, at, kind: "config.changed", category: "action", title: `Check removed${checkName ? `: ${checkName}` : ""}`, detail: actor };
    default: {
      const label = humanize(row.action);
      return { id, at, kind: "config.changed", category: "action", title: `${label.charAt(0).toUpperCase()}${label.slice(1)}${checkName ? `: ${checkName}` : ""}`, detail: actor, href: checkHref };
    }
  }
}

// ---- merge / filter ----

/** Newest first; ties broken by id so the order is stable across refreshes. */
export function compareTimeline(a: TimelineEntry, b: TimelineEntry): number {
  const ta = Date.parse(a.at), tb = Date.parse(b.at);
  if (ta !== tb) return tb - ta;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function mergeTimeline(lists: Array<Array<TimelineEntry | null>>, limit: number): TimelineEntry[] {
  const seen = new Set<string>();
  const all: TimelineEntry[] = [];
  for (const list of lists) for (const e of list) if (e && !seen.has(e.id)) { seen.add(e.id); all.push(e); }
  all.sort(compareTimeline);
  return all.slice(0, Math.max(0, limit));
}

export function buildTimeline(
  rows: { statusEvents: RawStatusEventRow[]; incidents: RawIncidentEventRow[]; commands: RawCommandRow[]; audit: RawAuditRow[] },
  serverId: string,
  limit: number,
): TimelineEntry[] {
  return mergeTimeline([
    rows.statusEvents.map(mapStatusEvent),
    rows.incidents.map(mapIncidentEvent),
    rows.commands.map(mapCommand),
    rows.audit.map((r) => mapAudit(r, serverId)),
  ], limit);
}

export const TIMELINE_FILTERS: ReadonlyArray<{ value: TimelineFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "failures", label: "Failures" },
  { value: "recoveries", label: "Recoveries" },
  { value: "actions", label: "Actions" },
];

const FILTER_CATEGORY: Record<Exclude<TimelineFilter, "all">, TimelineCategory> = { failures: "failure", recoveries: "recovery", actions: "action" };

export function isTimelineFilter(v: unknown): v is TimelineFilter {
  return v === "all" || v === "failures" || v === "recoveries" || v === "actions";
}

export function filterTimeline(entries: readonly TimelineEntry[], filter: TimelineFilter): TimelineEntry[] {
  if (filter === "all") return [...entries];
  const want = FILTER_CATEGORY[filter];
  return entries.filter((e) => e.category === want);
}

export function countByFilter(entries: readonly TimelineEntry[]): Record<TimelineFilter, number> {
  const out: Record<TimelineFilter, number> = { all: entries.length, failures: 0, recoveries: 0, actions: 0 };
  for (const e of entries) {
    if (e.category === "failure") out.failures += 1;
    else if (e.category === "recovery") out.recoveries += 1;
    else if (e.category === "action") out.actions += 1;
  }
  return out;
}

/** "just now" / "5m ago" / "3h ago" / "2d ago" relative to `now`; future times (clock skew) read as "just now". */
export function relativeTime(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "–";
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 45) return "just now";
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))}m ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}

/** Ids present in `next` but not in `prev` (used to flash freshly appended rows). Empty on the first load. */
export function newEntryIds(prev: readonly TimelineEntry[] | null, next: readonly TimelineEntry[]): Set<string> {
  if (!prev) return new Set();
  const before = new Set(prev.map((e) => e.id));
  return new Set(next.filter((e) => !before.has(e.id)).map((e) => e.id));
}
