// Presentation helpers for the live activity feed and small time-series derived client-side from data the UI already loads.
import type { StatusEventType } from "./api-types";
import type { Tone } from "./status";

export const EVENT_META: Record<StatusEventType, { label: string; tone: Tone }> = {
  "server.health_changed": { label: "Health changed", tone: "warning" },
  "agent.connected": { label: "Agent connected", tone: "good" },
  "agent.disconnected": { label: "Agent disconnected", tone: "critical" },
  "service.failed": { label: "Service failed", tone: "critical" },
  "service.recovered": { label: "Service recovered", tone: "good" },
  "docker.failed": { label: "Container failed", tone: "critical" },
  "docker.recovered": { label: "Container recovered", tone: "good" },
  "incident.created": { label: "Incident opened", tone: "critical" },
  "incident.auto_resolved": { label: "Incident auto-resolved", tone: "good" },
  "incident.resolved": { label: "Incident resolved", tone: "good" },
};

/** Counts per local calendar day for the last `days` days, oldest first. */
export function dayBuckets(isoList: Array<string | null | undefined>, days = 14, now = new Date()): { counts: number[]; labels: string[] } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1)).getTime();
  const counts = new Array<number>(days).fill(0);
  for (const iso of isoList) {
    if (!iso) continue;
    const t = new Date(iso).getTime();
    if (Number.isNaN(t) || t < start) continue;
    const idx = Math.floor((t - start) / 86_400_000);
    if (idx >= 0 && idx < days) counts[idx] += 1;
  }
  const labels = counts.map((_, i) => new Date(start + i * 86_400_000).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  return { counts, labels };
}

/**
 * Like dayBuckets, but split into three stacked series (critical / warning / everything else) so a chart
 * can show not just how many incidents opened each day but how bad they were — the thing you actually want
 * at a glance right after being paged. Computed client-side from data the dashboard already has loaded
 * (IncidentDto[]), so this needs no new endpoint.
 */
export function dayBucketsBySeverity(
  incidents: ReadonlyArray<{ createdAt: string | null | undefined; severity: string | null | undefined }>,
  days = 14,
  now = new Date(),
): { critical: number[]; warning: number[]; other: number[]; labels: string[] } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1)).getTime();
  const critical = new Array<number>(days).fill(0);
  const warning = new Array<number>(days).fill(0);
  const other = new Array<number>(days).fill(0);
  for (const inc of incidents) {
    if (!inc.createdAt) continue;
    const t = new Date(inc.createdAt).getTime();
    if (Number.isNaN(t) || t < start) continue;
    const idx = Math.floor((t - start) / 86_400_000);
    if (idx < 0 || idx >= days) continue;
    if (inc.severity === "critical") critical[idx] += 1;
    else if (inc.severity === "warning") warning[idx] += 1;
    else other[idx] += 1;
  }
  const labels = critical.map((_, i) => new Date(start + i * 86_400_000).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  return { critical, warning, other, labels };
}

/** Mean of each index across several series, ignoring nulls; indices with no data are dropped from the result. */
export function meanSeries(series: Array<Array<number | null>>): number[] {
  const len = Math.max(0, ...series.map((s) => s.length));
  const out: number[] = [];
  for (let i = 0; i < len; i++) {
    const vals = series.map((s) => s[i]).filter((v): v is number => typeof v === "number");
    if (vals.length) out.push(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  return out;
}
