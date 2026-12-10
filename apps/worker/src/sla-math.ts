// SLA / uptime math. PURE (no imports, no I/O) because the number it produces is quoted to customers: shared by the web
// app (reports page, exports, share links) and the worker (scheduled emails). All times are epoch milliseconds and every
// interval is half-open [start, end), so two back-to-back intervals never overlap and never leave a gap.
//
// Rules (also printed in every report):
//  - Downtime = union of incident intervals (opened_at to resolved_at; still-open incidents run to the end of the range).
//    Overlapping or duplicated incidents are counted once.
//  - Maintenance windows are EXCLUDED from both sides: that time is removed from the measured period and from downtime.
//  - Uptime % = (measured - downtime) / measured, measured = range (from the check's creation) minus maintenance.
//  - Snoozes ("silences") only mute notifications, so they do not change the arithmetic.
//  - If measured time is zero the result is null ("no data"), never 100 %.

export type Interval = { start: number; end: number };
export type OutageInput = { start: number; end: number | null };

/** Sorted, merged, non-empty intervals; touching intervals are joined. Invalid (NaN / reversed / empty) ones are dropped. */
export function mergeIntervals(intervals: ReadonlyArray<Interval>): Interval[] {
  const sorted = intervals
    .filter((i) => Number.isFinite(i.start) && Number.isFinite(i.end) && i.end > i.start)
    .map((i) => ({ start: i.start, end: i.end }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push(i);
  }
  return out;
}

export function clipIntervals(intervals: ReadonlyArray<Interval>, lo: number, hi: number): Interval[] {
  return intervals
    .map((i) => ({ start: Math.max(i.start, lo), end: Math.min(i.end, hi) }))
    .filter((i) => i.end > i.start);
}

export const totalMs = (intervals: ReadonlyArray<Interval>): number => intervals.reduce((sum, i) => sum + (i.end - i.start), 0);

/** `a` minus `b`. Both must already be merged (sorted, disjoint). */
export function subtractIntervals(a: ReadonlyArray<Interval>, b: ReadonlyArray<Interval>): Interval[] {
  const out: Interval[] = [];
  for (const x of a) {
    let cursor = x.start;
    for (const y of b) {
      if (y.end <= cursor) continue;
      if (y.start >= x.end) break;
      if (y.start > cursor) out.push({ start: cursor, end: y.start });
      cursor = Math.max(cursor, y.end);
      if (cursor >= x.end) break;
    }
    if (cursor < x.end) out.push({ start: cursor, end: x.end });
  }
  return out;
}

export type UptimeInput = {
  rangeStart: number;
  rangeEnd: number;
  /** The check did not exist before this; the earlier part of the range is not measured. */
  activeFrom?: number | null;
  outages: ReadonlyArray<OutageInput>;
  maintenance: ReadonlyArray<OutageInput>;
};

export type UptimeResult = {
  /** Wall-clock length of the measured range (from activeFrom). */
  periodMs: number;
  /** Maintenance time inside the range, removed from the denominator. */
  excludedMs: number;
  measuredMs: number;
  downMs: number;
  /** null when nothing was measured. */
  uptimePct: number | null;
  /** Downtime after maintenance exclusion, merged: what the availability table lists. */
  outages: Array<Interval & { ongoing: boolean }>;
  /** Mean time to recover over finished outages (ms); null when there are none. */
  mttrMs: number | null;
  /** Mean uptime between failures: measured up-time / number of outages (ms); null with no outages. */
  mtbfMs: number | null;
};

export function computeUptime(input: UptimeInput): UptimeResult {
  const lo = Math.max(input.rangeStart, input.activeFrom ?? input.rangeStart);
  const hi = input.rangeEnd;
  const empty: UptimeResult = { periodMs: 0, excludedMs: 0, measuredMs: 0, downMs: 0, uptimePct: null, outages: [], mttrMs: null, mtbfMs: null };
  if (!(hi > lo)) return empty;
  const toInterval = (o: OutageInput): Interval => ({ start: o.start, end: o.end === null ? hi : o.end });
  const maint = mergeIntervals(clipIntervals(input.maintenance.map(toInterval), lo, hi));
  const rawOutages = clipIntervals(input.outages.map(toInterval), lo, hi);
  const down = subtractIntervals(mergeIntervals(rawOutages), maint);
  const periodMs = hi - lo;
  const excludedMs = totalMs(maint);
  const measuredMs = periodMs - excludedMs;
  const downMs = totalMs(down);
  // An effective outage is "ongoing" when it reaches the range end and an incident still open at that moment overlaps it.
  const openOnes = input.outages.filter((o) => o.end === null || o.end >= hi);
  const listed = down.map((d) => ({ ...d, ongoing: d.end === hi && openOnes.some((o) => o.start < d.end) }));
  const finished = listed.filter((d) => !d.ongoing);
  const mttrMs = finished.length ? totalMs(finished) / finished.length : null;
  const mtbfMs = listed.length && measuredMs > 0 ? (measuredMs - downMs) / listed.length : null;
  if (measuredMs <= 0) return { ...empty, periodMs, excludedMs, measuredMs: 0 };
  return { periodMs, excludedMs, measuredMs, downMs, uptimePct: Math.min(100, Math.max(0, ((measuredMs - downMs) / measuredMs) * 100)), outages: listed, mttrMs, mtbfMs };
}

/** Group figure (a server or a tag): the plain mean of member uptimes that have data, so a big server does not dominate by check count.
 * Downtime and outage counts are sums. null when no member has data. */
export function groupUptime(members: ReadonlyArray<Pick<UptimeResult, "uptimePct" | "downMs" | "outages">>): { uptimePct: number | null; downMs: number; outageCount: number } {
  const withData = members.filter((m) => m.uptimePct !== null);
  const pct = withData.length ? withData.reduce((s, m) => s + (m.uptimePct as number), 0) / withData.length : null;
  return { uptimePct: pct, downMs: members.reduce((s, m) => s + m.downMs, 0), outageCount: members.reduce((s, m) => s + m.outages.length, 0) };
}

/** Floors to 3 decimals so 99.9996 never prints as "100%". null / NaN -> "n/a". */
export function formatSlaPct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return "n/a";
  if (pct >= 100) return "100%";
  if (pct <= 0) return "0%";
  const floored = Math.floor(pct * 1000) / 1000;
  return `${floored.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}%`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "n/a";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export type RangePreset = "week" | "month" | "quarter" | "custom";
export const MAX_RANGE_DAYS = 366;

/** Resolves a preset to a UTC range. week = the last 7 full days, month / quarter = the previous complete calendar month / quarter.
 * custom needs from < to (ISO strings), at most 366 days, and is clamped to `now` (a report never covers the future). */
export function resolveRange(preset: RangePreset, now: Date, custom?: { from?: string | null; to?: string | null }): { start: Date; end: Date } | { error: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  if (preset === "week") {
    const end = new Date(Date.UTC(y, m, now.getUTCDate()));
    return { start: new Date(end.getTime() - 7 * 86_400_000), end };
  }
  if (preset === "month") return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 1)) };
  if (preset === "quarter") {
    const q = Math.floor(m / 3) * 3;
    return { start: new Date(Date.UTC(y, q - 3, 1)), end: new Date(Date.UTC(y, q, 1)) };
  }
  if (preset !== "custom") return { error: "Unknown range." };
  const from = custom?.from ? new Date(custom.from) : null;
  const to = custom?.to ? new Date(custom.to) : null;
  if (!from || !to || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return { error: "Custom range needs valid from and to dates." };
  const end = new Date(Math.min(to.getTime(), now.getTime()));
  if (!(end.getTime() > from.getTime())) return { error: "The range must end after it starts (and cannot be in the future)." };
  if (end.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000) return { error: `The range is limited to ${MAX_RANGE_DAYS} days.` };
  return { start: from, end };
}
