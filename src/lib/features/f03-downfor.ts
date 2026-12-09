// F03 "Down for …": pure helpers shared by the UI (DownFor) and tests. No React, no DB: safe on both sides.

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Elapsed time as "45s" / "12m 5s" / "2h 14m" / "3d 4h". `compact` keeps only the largest unit ("2h", "3d").
 * Negative, NaN or infinite input is treated as 0 ("0s"). */
export function formatDuration(ms: number, opts: { compact?: boolean } = {}): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const days = Math.floor(safe / DAY);
  const hours = Math.floor((safe % DAY) / HOUR);
  const minutes = Math.floor((safe % HOUR) / MIN);
  const seconds = Math.floor((safe % MIN) / SEC);
  const [major, minor]: [string, string | null] =
    days > 0 ? [`${days}d`, hours > 0 ? `${hours}h` : null]
    : hours > 0 ? [`${hours}h`, minutes > 0 ? `${minutes}m` : null]
    : minutes > 0 ? [`${minutes}m`, seconds > 0 ? `${seconds}s` : null]
    : [`${seconds}s`, null];
  return opts.compact || !minor ? major : `${major} ${minor}`;
}

/** "Down for 45s" / "Down for 2h 14m" / "Down for 3d 4h". An empty prefix returns the bare duration. */
export function formatDownFor(ms: number, prefix = "Down for", opts: { compact?: boolean } = {}): string {
  const d = formatDuration(ms, opts);
  return prefix ? `${prefix} ${d}` : d;
}

/** "Up for 45s" / "Up for 2h 14m" / "Up for 13d 5h". An empty prefix returns the bare duration. */
export function formatUpFor(ms: number, prefix = "Up for", opts: { compact?: boolean } = {}): string {
  const d = formatDuration(ms, opts);
  return prefix ? `${prefix} ${d}` : d;
}

/** How often a DownFor showing this elapsed time needs to re-render: every second under an hour
 * (the seconds/minutes move), every 30 s after that (only minutes/hours move). */
export function tickPeriodFor(elapsedMs: number): 1000 | 30000 {
  return elapsedMs < HOUR ? 1000 : 30000;
}

/** Parses an ISO string / Date into epoch ms; null for null / invalid input. */
export function toEpochMs(since: string | Date | null | undefined): number | null {
  if (since == null) return null;
  const t = since instanceof Date ? since.getTime() : new Date(since).getTime();
  return Number.isNaN(t) ? null : t;
}

export type StreakResult = { status: string; at: string | Date };

/** Start of the CURRENT failing streak: the first non-ok result after the latest ok result. With no ok result at all
 * (in the window given), the earliest result. Returns null when there are no results or the latest result is ok
 * (nothing is failing). Input order does not matter. Mirrors the SQL in f03-downfor-query.ts. */
export function downSince(results: StreakResult[]): string | null {
  const rows = results
    .map((r) => ({ status: r.status, t: toEpochMs(r.at) }))
    .filter((r): r is { status: string; t: number } => r.t !== null)
    .sort((a, b) => a.t - b.t);
  if (rows.length === 0 || rows[rows.length - 1].status === "ok") return null;
  let lastOk = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].status === "ok") { lastOk = i; break; }
  return new Date(rows[lastOk + 1].t).toISOString();
}
