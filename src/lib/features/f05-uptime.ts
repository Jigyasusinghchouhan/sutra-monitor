// F05 — 24h uptime strip: pure helpers shared by the API route (hours clamp) and the UI (tones, overall %, labels).
// No imports on purpose: safe for both the server and client bundles, and trivially unit-testable.

/** One hour of one check. `okPct` is null when the hour has no results; `samples` = results counted that hour. */
export type UptimePoint = { hour: string; okPct: number | null; samples?: number };
/** GET /api/servers/[id]/uptime-strips → `{ [checkId]: UptimePoint[] }`, oldest hour first. */
export type UptimeStrips = Record<string, UptimePoint[]>;
export type UptimeTone = "good" | "warning" | "critical" | "unknown";

export const DEFAULT_HOURS = 24;
export const MIN_HOURS = 1;
export const MAX_HOURS = 168;

/** `?hours=` → an integer in [1, 168]; missing / blank / non-numeric falls back to 24. */
export function clampHours(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw.trim() === "") return DEFAULT_HOURS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_HOURS;
  return Math.min(MAX_HOURS, Math.max(MIN_HOURS, Math.round(n)));
}

/** Segment colour: green ≥ 99 %, amber 90 – < 99 %, red < 90 %, grey = no data. */
export function uptimeTone(okPct: number | null | undefined): UptimeTone {
  if (okPct === null || okPct === undefined || !Number.isFinite(okPct)) return "unknown";
  if (okPct >= 99) return "good";
  if (okPct >= 90) return "warning";
  return "critical";
}

/** Overall % across the hours that have data, weighted by each hour's result count (`samples`).
 * Hours without a sample count weigh 1, so a plain `{ hour, okPct }` series gives the mean of its non-null hours.
 * Null when no hour has data. */
export function overallUptime(points: ReadonlyArray<UptimePoint> | null | undefined): number | null {
  if (!points) return null;
  let weighted = 0;
  let weight = 0;
  for (const p of points) {
    if (p.okPct === null || !Number.isFinite(p.okPct)) continue;
    const w = typeof p.samples === "number" ? p.samples : 1;
    if (!Number.isFinite(w) || w <= 0) continue;
    weighted += p.okPct * w;
    weight += w;
  }
  return weight > 0 ? weighted / weight : null;
}

/** Percent label for the strip: 100 % and 0 % without decimals, otherwise one decimal floored so 99.96 never shows as "100%". */
export function formatUptimePct(okPct: number | null | undefined): string {
  if (okPct === null || okPct === undefined || !Number.isFinite(okPct)) return "–";
  if (okPct >= 100) return "100%";
  if (okPct <= 0) return "0%";
  return `${(Math.floor(okPct * 10) / 10).toFixed(1)}%`;
}

/** "14:00–15:00" in the viewer's local time (hour bucket start → +1h). Invalid input → "–". */
export function hourRangeLabel(iso: string, locale?: string): string {
  const start = new Date(iso);
  if (Number.isNaN(start.getTime())) return "–";
  const end = new Date(start.getTime() + 3_600_000);
  const fmt = (d: Date) => d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return `${fmt(start)}–${fmt(end)}`;
}

/** A series of `hours` empty hours ending at the current hour (used while loading or for a check the API did not return). */
export function emptySeries(hours: number = DEFAULT_HOURS, now: Date = new Date()): UptimePoint[] {
  const top = new Date(now.getTime());
  top.setMinutes(0, 0, 0);
  return Array.from({ length: hours }, (_, i) => ({ hour: new Date(top.getTime() - (hours - 1 - i) * 3_600_000).toISOString(), okPct: null }));
}
