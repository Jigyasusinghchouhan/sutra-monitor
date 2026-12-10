// On-call rotation maths. PURE: no I/O, shared by the worker (resolve "who is on call" when an escalation step fires), the API and the
// dashboard. Shift boundaries are wall-clock times in the schedule's timezone, so a 09:00 handoff stays 09:00 across DST changes
// (a shift is 23 or 25 hours long on the transition day). A wall-clock time that does not exist (spring-forward gap) resolves to the
// first instant after the gap; an ambiguous one (fall-back overlap) resolves to its first occurrence.

export type Rotation = "daily" | "weekly";

export type OnCallSchedule = {
  timezone: string;
  rotation: Rotation;
  /** "HH:MM", local to `timezone`. */
  handoffTime: string;
  /** 0 = Sunday .. 6 = Saturday. Only used by weekly rotations. */
  handoffWeekday: number;
  /** "YYYY-MM-DD", local date the rotation starts on (weekly: first handoffWeekday on or after it). */
  anchorDate: string;
  /** Rotation order (admin ids). */
  participants: string[];
};

export type OnCallOverride = { id: string; userId: string; startsAt: Date; endsAt: Date; createdAt: Date };

export type OnCallSegment = { start: Date; end: Date; userId: string; source: "rotation" | "override"; overrideId?: string };

const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

export function isValidLocalDate(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(tz, f);
  }
  return f;
}

/** Offset of `tz` from UTC at the given instant, in ms (local = utc + offset). */
export function tzOffsetMs(instantMs: number, tz: string): number {
  const whole = Math.floor(instantMs / 1000) * 1000;
  const parts: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(whole))) if (p.type !== "literal") parts[p.type] = Number(p.value);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second) - whole;
}

/** The UTC instant at which the wall clock in `tz` reads the given local date and time. */
export function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, tz: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const o1 = tzOffsetMs(guess, tz);
  const t1 = guess - o1;
  const o2 = tzOffsetMs(t1, tz);
  if (o1 === o2) return new Date(t1);
  const t2 = guess - o2;
  if (tzOffsetMs(t2, tz) === o2) return new Date(t2);
  return new Date(t1); // spring-forward gap: the first instant after the gap
}

/** Local calendar date (UTC-midnight milliseconds) in `tz` at an instant. */
function localDayMs(instantMs: number, tz: string): number {
  return Math.floor((instantMs + tzOffsetMs(instantMs, tz)) / DAY_MS) * DAY_MS;
}

const periodDays = (s: OnCallSchedule) => (s.rotation === "daily" ? 1 : 7);

/** Local date (UTC-midnight ms) of shift 0. */
function firstShiftDayMs(s: OnCallSchedule): number {
  const m = DATE_RE.exec(s.anchorDate)!;
  let day = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (s.rotation === "weekly") {
    const delta = (s.handoffWeekday - new Date(day).getUTCDay() + 7) % 7;
    day += delta * DAY_MS;
  }
  return day;
}

/** Start instant of shift k (k >= 0). */
export function shiftStart(s: OnCallSchedule, k: number): Date {
  const day = new Date(firstShiftDayMs(s) + k * periodDays(s) * DAY_MS);
  const t = TIME_RE.exec(s.handoffTime)!;
  return zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Number(t[1]), Number(t[2]), s.timezone);
}

/** Index of the shift containing `at`, or -1 when the rotation has not started yet. */
function shiftIndexAt(s: OnCallSchedule, at: Date): number {
  if (at.getTime() < shiftStart(s, 0).getTime()) return -1;
  const dayDiff = Math.round((localDayMs(at.getTime(), s.timezone) - firstShiftDayMs(s)) / DAY_MS);
  let k = Math.max(0, Math.floor(dayDiff / periodDays(s)));
  while (k > 0 && shiftStart(s, k).getTime() > at.getTime()) k--;
  while (shiftStart(s, k + 1).getTime() <= at.getTime()) k++;
  return k;
}

const participantFor = (s: OnCallSchedule, k: number): string => s.participants[k % s.participants.length];

export type RotationShift = { start: Date; end: Date; userId: string };

/** The plain rotation (no overrides) clipped to [from, to). */
export function rotationShifts(s: OnCallSchedule, from: Date, to: Date): RotationShift[] {
  if (s.participants.length === 0 || to.getTime() <= from.getTime()) return [];
  const out: RotationShift[] = [];
  let k = Math.max(0, shiftIndexAt(s, from));
  for (;; k++) {
    const start = shiftStart(s, k);
    if (start.getTime() >= to.getTime()) break;
    const end = shiftStart(s, k + 1);
    if (end.getTime() <= from.getTime()) continue;
    out.push({ start: new Date(Math.max(start.getTime(), from.getTime())), end: new Date(Math.min(end.getTime(), to.getTime())), userId: participantFor(s, k) });
  }
  return out;
}

function winningOverride(overrides: OnCallOverride[], at: number): OnCallOverride | null {
  let best: OnCallOverride | null = null;
  for (const o of overrides) {
    if (o.startsAt.getTime() <= at && at < o.endsAt.getTime() && (!best || o.createdAt.getTime() >= best.createdAt.getTime())) best = o;
  }
  return best;
}

/** The segments covering [from, to): rotation shifts with overrides applied, adjacent identical segments merged. */
export function onCallTimeline(s: OnCallSchedule, overrides: OnCallOverride[], from: Date, to: Date): OnCallSegment[] {
  if (to.getTime() <= from.getTime()) return [];
  const shifts = rotationShifts(s, from, to);
  const points = new Set<number>([from.getTime(), to.getTime()]);
  for (const sh of shifts) { points.add(sh.start.getTime()); points.add(sh.end.getTime()); }
  for (const o of overrides) for (const t of [o.startsAt.getTime(), o.endsAt.getTime()]) if (t > from.getTime() && t < to.getTime()) points.add(t);
  const sorted = [...points].filter((t) => t >= from.getTime() && t <= to.getTime()).sort((a, b) => a - b);
  const out: OnCallSegment[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    const ov = winningOverride(overrides, a);
    const base = shifts.find((sh) => sh.start.getTime() <= a && a < sh.end.getTime());
    const seg: OnCallSegment | null = ov ? { start: new Date(a), end: new Date(b), userId: ov.userId, source: "override", overrideId: ov.id }
      : base ? { start: new Date(a), end: new Date(b), userId: base.userId, source: "rotation" } : null;
    if (!seg) continue;
    const last = out[out.length - 1];
    if (last && last.end.getTime() === seg.start.getTime() && last.userId === seg.userId && last.source === seg.source && last.overrideId === seg.overrideId) last.end = seg.end;
    else out.push(seg);
  }
  return out;
}

export type OnCallNow = { userId: string; source: "rotation" | "override"; overrideId?: string; until: Date };

/** Who is on call at `at` (null: nobody, i.e. no participants or the rotation has not started). `until` is when this person's
 * uninterrupted stretch ends (capped one rotation cycle ahead for a single-person rotation). */
export function resolveOnCall(s: OnCallSchedule, overrides: OnCallOverride[], at: Date): OnCallNow | null {
  if (s.participants.length === 0) return null;
  const horizon = new Date(at.getTime() + periodDays(s) * (s.participants.length + 2) * DAY_MS);
  const ahead = onCallTimeline(s, overrides, at, horizon);
  const seg = ahead[0];
  if (!seg || seg.start.getTime() > at.getTime()) return null;
  let until = seg.end;
  for (const next of ahead.slice(1)) {
    if (next.userId !== seg.userId || next.start.getTime() > until.getTime()) break;
    until = next.end;
  }
  return { userId: seg.userId, source: seg.source, overrideId: seg.overrideId, until };
}

export type OnCallNext = { userId: string; source: "rotation" | "override"; start: Date; end: Date };

/** The next stretch, after the current one, handed to a different person (or the first stretch when nobody is on call now). */
export function resolveNextOnCall(s: OnCallSchedule, overrides: OnCallOverride[], at: Date, horizonDays = 90): OnCallNext | null {
  const now = resolveOnCall(s, overrides, at);
  const segments = onCallTimeline(s, overrides, at, new Date(at.getTime() + horizonDays * DAY_MS));
  for (const seg of segments) {
    if (seg.start.getTime() < (now ? now.until.getTime() : at.getTime())) continue;
    if (now && seg.userId === now.userId) continue;
    return { userId: seg.userId, source: seg.source, start: seg.start, end: seg.end };
  }
  return null;
}

export type ScheduleInput = {
  name: string; timezone: string; rotation: Rotation; handoffTime: string; handoffWeekday: number; anchorDate: string; participants: string[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateScheduleInput(body: unknown): { ok: true; value: ScheduleInput } | { ok: false; error: string } {
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (name.length < 1 || name.length > 80) return { ok: false, error: "Schedule name must be 1 to 80 characters." };
  if (!isValidTimezone(o.timezone)) return { ok: false, error: "Choose a valid IANA timezone, for example Asia/Kolkata." };
  if (o.rotation !== "daily" && o.rotation !== "weekly") return { ok: false, error: "Rotation must be daily or weekly." };
  if (typeof o.handoffTime !== "string" || !TIME_RE.test(o.handoffTime)) return { ok: false, error: "Handoff time must be HH:MM (24 hour)." };
  const weekday = o.handoffWeekday === undefined ? 1 : Number(o.handoffWeekday);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return { ok: false, error: "Handoff weekday must be 0 (Sunday) to 6 (Saturday)." };
  if (!isValidLocalDate(o.anchorDate)) return { ok: false, error: "Start date must be a valid date (YYYY-MM-DD)." };
  const people = o.participants;
  if (!Array.isArray(people) || people.length < 1 || people.length > 50) return { ok: false, error: "A schedule needs 1 to 50 participants." };
  if (!people.every((p) => typeof p === "string" && UUID.test(p))) return { ok: false, error: "Participants must be user ids." };
  if (new Set(people).size !== people.length) return { ok: false, error: "A person can appear in the rotation only once." };
  return { ok: true, value: { name, timezone: o.timezone, rotation: o.rotation, handoffTime: o.handoffTime, handoffWeekday: weekday, anchorDate: o.anchorDate, participants: people as string[] } };
}

export function validateOverrideInput(body: unknown, now: Date = new Date()): { ok: true; value: { userId: string; startsAt: Date; endsAt: Date; reason: string | null } } | { ok: false; error: string } {
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (typeof o.userId !== "string" || !UUID.test(o.userId)) return { ok: false, error: "Choose the person who covers the shift." };
  const startsAt = new Date(String(o.startsAt));
  const endsAt = new Date(String(o.endsAt));
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) return { ok: false, error: "Start and end must be valid date-times." };
  if (endsAt.getTime() <= startsAt.getTime()) return { ok: false, error: "The override must end after it starts." };
  if (endsAt.getTime() <= now.getTime()) return { ok: false, error: "The override is already over." };
  if (endsAt.getTime() - startsAt.getTime() > 90 * DAY_MS) return { ok: false, error: "An override can be at most 90 days long." };
  const reason = typeof o.reason === "string" && o.reason.trim() ? o.reason.trim() : null;
  if (reason && reason.length > 200) return { ok: false, error: "Reason must be 200 characters or fewer." };
  return { ok: true, value: { userId: o.userId, startsAt, endsAt, reason } };
}
