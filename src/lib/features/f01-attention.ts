import type { DashboardSummaryDto } from "@/lib/api-types";

/**
 * F01 needs-attention bar: pure derivation from GET /api/dashboard/summary.
 * Every count the bar needs already exists in DashboardSummaryDto, so nothing is added to shared types.
 * Inputs are treated defensively (a partial / older payload must never crash the layout).
 */
export type AttentionTone = "critical" | "warning";
export type AttentionKey = "servers" | "incidents" | "agents" | "checks";
export type AttentionPart = { key: AttentionKey; count: number; label: string; detail?: string; href: string; tone: AttentionTone };
export type AttentionState = { visible: boolean; tone: AttentionTone; total: number; parts: AttentionPart[] };

/**
 * Link targets. None of these pages reads a filter query param today (Servers only reads `?view=`, which
 * is a layout toggle; Incidents/Agents keep their tab/filter in component state), so every part links to
 * the page itself. Failing checks have no list page of their own: the Dashboard's "Failing checks" panel
 * is where they are listed.
 */
export const ATTENTION_LINKS: Record<AttentionKey, string> = {
  servers: "/servers?health=unhealthy",
  incidents: "/incidents",
  agents: "/agents",
  checks: "/websites?status=Down",
};

type SummaryLike = {
  servers?: Partial<DashboardSummaryDto["servers"]> | null;
  agents?: Partial<DashboardSummaryDto["agents"]> | null;
  incidents?: Partial<DashboardSummaryDto["incidents"]> | null;
  checks?: Partial<DashboardSummaryDto["checks"]> | null;
};

/** Non-negative integer, or 0 for anything else (null, NaN, strings, negatives). */
export function safeCount(v: unknown): number {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export function deriveAttention(summary: SummaryLike | null | undefined): AttentionState {
  if (!summary) return { visible: false, tone: "warning", total: 0, parts: [] };
  const unhealthy = safeCount(summary.servers?.unhealthy);
  const open = safeCount(summary.incidents?.open);
  // Critical can never exceed open (they are counted from the same rows); clamp in case of a racy payload.
  const critical = Math.min(safeCount(summary.incidents?.critical), open);
  const offline = safeCount(summary.agents?.offline);
  const failing = safeCount(summary.checks?.failing);

  const parts: AttentionPart[] = [];
  if (unhealthy > 0) parts.push({ key: "servers", count: unhealthy, label: plural(unhealthy, "server unhealthy", "servers unhealthy"), href: ATTENTION_LINKS.servers, tone: "critical" });
  if (open > 0) parts.push({ key: "incidents", count: open, label: plural(open, "open incident", "open incidents"), detail: critical > 0 ? `${critical} critical` : undefined, href: ATTENTION_LINKS.incidents, tone: critical > 0 ? "critical" : "warning" });
  if (offline > 0) parts.push({ key: "agents", count: offline, label: plural(offline, "agent offline", "agents offline"), href: ATTENTION_LINKS.agents, tone: "critical" });
  if (failing > 0) parts.push({ key: "checks", count: failing, label: plural(failing, "failing check", "failing checks"), href: ATTENTION_LINKS.checks, tone: "warning" });

  return {
    visible: parts.length > 0,
    tone: parts.some((p) => p.tone === "critical") ? "critical" : "warning",
    total: parts.reduce((sum, p) => sum + p.count, 0),
    parts,
  };
}

/** Plain-text sentence, e.g. "2 servers unhealthy · 3 open incidents (1 critical)" (used for aria labels). */
export function attentionText(state: AttentionState): string {
  return state.parts.map((p) => `${p.count} ${p.label}${p.detail ? ` (${p.detail})` : ""}`).join(" · ");
}
