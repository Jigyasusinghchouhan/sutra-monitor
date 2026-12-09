// F02 — "Problems by server": pure grouping/sorting of failing components + open incidents per server.
// No React, no fetch: the Dashboard component feeds it GET /api/servers and GET /api/incidents payloads.
import type { IncidentDto, ServerDto } from "@/lib/api-types";
import { CHECK_TYPE_TO_KIND, categorize, issueLabel, type ComponentCategory } from "@/lib/components";
import type { Hosting, Severity } from "@/lib/status";

export type F02Category = ComponentCategory | "other";

export type F02Chip = {
  checkId: string;
  name: string;
  checkType: string;
  category: F02Category;
  /** Human label for the problem ("Docker container down"), from issueLabel(). */
  issue: string;
  since: string | null;
  /** Severity of the open incident for this check, or null when the check fails without an open incident (yet). */
  severity: Severity | null;
  incidentId: string | null;
};

export type F02Group = {
  serverId: string;
  serverName: string;
  environment: Hosting;
  worstSeverity: Severity;
  chips: F02Chip[];
  failingCount: number;
  openIncidents: number;
};

export const F02_SEVERITY_RANK: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

/** A check that is failing but has no open incident yet (e.g. below the failure threshold) counts as a warning. */
export const F02_DEFAULT_FAILING_SEVERITY: Severity = "warning";

type FailingItem = ServerDto["failing"][number];
type ServerInput = Pick<ServerDto, "id" | "name" | "environment" | "failing">;
type IncidentInput = Pick<IncidentDto, "id" | "status" | "severity" | "serverId" | "checkId" | "createdAt">;

/** The API already categorises; for "other" we re-derive from the check type with the shared helpers when possible. */
export function chipCategory(f: Pick<FailingItem, "category" | "checkType" | "name">): F02Category {
  if (f.category !== "other") return f.category;
  const kind = CHECK_TYPE_TO_KIND[f.checkType];
  return kind ? categorize(kind, f.name) : "other";
}

const worse = (a: Severity, b: Severity): Severity => (F02_SEVERITY_RANK[a] <= F02_SEVERITY_RANK[b] ? a : b);

/** One group per server that has failing components or open incidents, worst first. */
export function groupProblemsByServer(servers: readonly ServerInput[], incidents: readonly IncidentInput[]): F02Group[] {
  // Open incidents per server, and the most severe open incident per check.
  const openByServer = new Map<string, IncidentInput[]>();
  for (const i of incidents) {
    if (i.status !== "open" || !i.serverId) continue;
    const list = openByServer.get(i.serverId) ?? [];
    list.push(i);
    openByServer.set(i.serverId, list);
  }

  const groups: F02Group[] = [];
  for (const s of servers) {
    const open = openByServer.get(s.id) ?? [];
    if (s.failing.length === 0 && open.length === 0) continue;

    const byCheck = new Map<string, IncidentInput>();
    for (const i of open) {
      const cur = byCheck.get(i.checkId);
      if (!cur || F02_SEVERITY_RANK[i.severity] < F02_SEVERITY_RANK[cur.severity]) byCheck.set(i.checkId, i);
    }

    const chips: F02Chip[] = s.failing.map((f) => {
      const inc = byCheck.get(f.checkId) ?? null;
      const category = chipCategory(f);
      return {
        checkId: f.checkId, name: f.name, checkType: f.checkType, category,
        issue: issueLabel(f.checkType, category === "other" ? undefined : category),
        since: f.since, severity: inc?.severity ?? null, incidentId: inc?.id ?? null,
      };
    });
    chips.sort((a, b) => F02_SEVERITY_RANK[a.severity ?? F02_DEFAULT_FAILING_SEVERITY] - F02_SEVERITY_RANK[b.severity ?? F02_DEFAULT_FAILING_SEVERITY] || a.name.localeCompare(b.name));

    let worst: Severity | null = null;
    for (const i of open) worst = worst ? worse(worst, i.severity) : i.severity;
    if (chips.some((c) => c.severity === null)) worst = worst ? worse(worst, F02_DEFAULT_FAILING_SEVERITY) : F02_DEFAULT_FAILING_SEVERITY;

    groups.push({
      serverId: s.id, serverName: s.name, environment: s.environment,
      worstSeverity: worst ?? F02_DEFAULT_FAILING_SEVERITY,
      chips, failingCount: chips.length, openIncidents: open.length,
    });
  }

  return groups.sort((a, b) =>
    F02_SEVERITY_RANK[a.worstSeverity] - F02_SEVERITY_RANK[b.worstSeverity]
    || b.failingCount - a.failingCount
    || b.openIncidents - a.openIncidents
    || a.serverName.localeCompare(b.serverName));
}

/** Totals for the panel header. */
export function summarizeGroups(groups: readonly F02Group[]): { servers: number; failing: number; openIncidents: number } {
  return groups.reduce((t, g) => ({ servers: t.servers + 1, failing: t.failing + g.failingCount, openIncidents: t.openIncidents + g.openIncidents }), { servers: 0, failing: 0, openIncidents: 0 });
}
