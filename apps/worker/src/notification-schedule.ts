// Per-server notification schedule ("working hours"). Pure: no I/O, shared by the worker (to suppress notifications), the API
// (validation) and the dashboard (the "notifications paused" badge). Monitoring and incidents are never touched by this.

export type NotificationSchedule = {
  enabled: boolean;
  /** IANA timezone, e.g. "Asia/Kolkata". */
  timezone: string;
  /** ISO weekdays the working period STARTS on: 1 = Monday … 7 = Sunday. */
  days: number[];
  /** "HH:MM", 24 h. Start is inclusive, end is exclusive. */
  start: string;
  end: string;
};

export const DEFAULT_TIMEZONE = "Asia/Kolkata";
export const DEFAULT_SCHEDULE: NotificationSchedule = { enabled: false, timezone: DEFAULT_TIMEZONE, days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" };
export const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const toMinutes = (hhmm: string): number | null => { const m = TIME_RE.exec(hhmm); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

/** Returns a list of problems (empty = valid). Used by the API before anything is stored. */
export function validateSchedule(input: unknown): { ok: true; value: NotificationSchedule } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (typeof o.enabled !== "boolean") errors.push("enabled must be true or false.");
  if (!isValidTimezone(o.timezone)) errors.push("timezone must be a valid IANA timezone such as Asia/Kolkata.");
  const days = Array.isArray(o.days) ? o.days : null;
  if (!days || days.length === 0 || !days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)) errors.push("days must list at least one weekday, 1 (Monday) to 7 (Sunday).");
  const s = typeof o.start === "string" ? toMinutes(o.start) : null, e = typeof o.end === "string" ? toMinutes(o.end) : null;
  if (s === null) errors.push("start must be a time like 09:00.");
  if (e === null) errors.push("end must be a time like 18:00.");
  if (s !== null && e !== null && s === e) errors.push("start and end must differ.");
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { enabled: o.enabled as boolean, timezone: o.timezone as string, days: [...new Set(days as number[])].sort((a, b) => a - b), start: o.start as string, end: o.end as string } };
}

const WEEKDAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** The weekday (1–7) and minutes since midnight at `at`, as the wall clock reads in `timezone` (DST handled by the platform). */
export function localParts(at: Date, timezone: string): { weekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { weekday: WEEKDAY[get("weekday")] ?? 1, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/**
 * Is `at` inside the working period? Notifications are sent inside and discarded outside.
 * - Disabled, or an unusable schedule (no days, equal start/end, bad times/timezone) => true: a configuration problem must never silence alerts.
 * - Same-day period (09:00–18:00): working day D, start <= time < end.
 * - Overnight period (22:00–07:00): it belongs to the day it STARTS on, so Friday 22:00 – Saturday 07:00 counts as Friday.
 */
export function isWithinWorkingHours(s: NotificationSchedule | null | undefined, at: Date = new Date()): boolean {
  if (!s || !s.enabled) return true;
  const start = toMinutes(s.start), end = toMinutes(s.end);
  if (start === null || end === null || start === end || s.days.length === 0 || !isValidTimezone(s.timezone)) return true;
  const { weekday, minutes } = localParts(at, s.timezone);
  if (start < end) return s.days.includes(weekday) && minutes >= start && minutes < end;
  const previous = weekday === 1 ? 7 : weekday - 1;
  return (s.days.includes(weekday) && minutes >= start) || (s.days.includes(previous) && minutes < end);
}

/** "Mon–Fri 09:00–18:00 Asia/Kolkata" for badges and tooltips. */
export function describeSchedule(s: NotificationSchedule): string {
  const sorted = [...s.days].sort((a, b) => a - b);
  const consecutive = sorted.length > 1 && sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  const days = consecutive ? `${DAY_LABELS[sorted[0] - 1]}–${DAY_LABELS[sorted[sorted.length - 1] - 1]}` : sorted.map((d) => DAY_LABELS[d - 1]).join(", ");
  return `${days} ${s.start}–${s.end} ${s.timezone}`;
}
