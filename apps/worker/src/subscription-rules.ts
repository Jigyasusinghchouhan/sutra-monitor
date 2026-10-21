// F14 per-person alert preferences: the PURE rules (no I/O, no imports) shared by the worker (fan-out + delivery),
// the web API (validation) and the tests. Keep it dependency-free so the web bundle can import it directly.

export type Severity = "info" | "warning" | "critical";
export const SEVERITIES: readonly Severity[] = ["info", "warning", "critical"];
const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

/** The incident events a person can subscribe to (reminders and delivery-failure notices stay team-only). */
export const SUBSCRIBABLE_EVENTS = ["failure", "recovery", "escalation"] as const;
export type SubscribableEvent = (typeof SUBSCRIBABLE_EVENTS)[number];

export type SubscriptionRule = {
  paused: boolean;
  eventTypes: readonly string[];
  minSeverity: string;
  serverScope: string;          // 'all' | 'selected'
  serverIds: readonly string[];
};

export type AlertEvent = { eventType: string; severity: string; serverId: string | null };

export function isSeverity(value: unknown): value is Severity {
  return typeof value === "string" && (SEVERITIES as readonly string[]).includes(value);
}

/** Does this person want this event? Not paused, event type selected, severity >= their minimum, server in scope.
 * A check without a server (website / SSL checks) is only in scope for 'all'. Unknown severities never match. */
export function matchesSubscription(rule: SubscriptionRule, event: AlertEvent): boolean {
  if (rule.paused) return false;
  if (!rule.eventTypes.includes(event.eventType)) return false;
  if (!isSeverity(event.severity) || !isSeverity(rule.minSeverity)) return false;
  if (SEVERITY_RANK[event.severity] < SEVERITY_RANK[rule.minSeverity]) return false;
  if (rule.serverScope === "all") return true;
  if (rule.serverScope !== "selected") return false;
  return event.serverId !== null && rule.serverIds.includes(event.serverId);
}

/** "HH:MM" or "HH:MM:SS" (what Postgres returns for a TIME) -> minutes after midnight, or null when malformed. */
export function parseTimeOfDay(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?$/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** "HH:MM" for a TIME value coming back from Postgres ("22:00:00"), or null. */
export function formatTimeOfDay(value: unknown): string | null {
  const minutes = parseTimeOfDay(value);
  if (minutes === null) return null;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string" || timeZone.length === 0 || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Minutes after local midnight of `now` in `timeZone` (an invalid zone falls back to UTC, never throws). */
export function localMinutes(now: Date, timeZone: string): number {
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24; // some ICU builds still print "24" at midnight
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

export type QuietHours = { quietStart: string | null; quietEnd: string | null; timezone: string };

/** Half-open local window [start, end). start === end (or either missing) means "no quiet hours".
 * start > end crosses midnight: 22:00 -> 07:00 is quiet from 22:00 through 06:59 local time. */
export function isQuietAt(now: Date, quiet: QuietHours): boolean {
  const start = parseTimeOfDay(quiet.quietStart);
  const end = parseTimeOfDay(quiet.quietEnd);
  if (start === null || end === null || start === end) return false;
  const m = localMinutes(now, quiet.timezone);
  return start < end ? m >= start && m < end : m >= start || m < end;
}

/** If `now` falls inside the quiet window, the instant it ends (start of the local minute `quiet_end`); else null.
 * Computed as "minutes left until the local end time", so it is correct across midnight. Across a DST shift inside
 * the window it can be off by the shift; the worker re-checks at claim time and simply holds again if still quiet. */
export function quietHoldUntil(now: Date, quiet: QuietHours): Date | null {
  if (!isQuietAt(now, quiet)) return null;
  const end = parseTimeOfDay(quiet.quietEnd)!;
  const m = localMinutes(now, quiet.timezone);
  const minutesLeft = (end - m + 1440) % 1440 || 1440;
  const minuteStart = Math.floor(now.getTime() / 60_000) * 60_000;
  return new Date(minuteStart + minutesLeft * 60_000);
}

/** Masked, non-secret hint for a saved webhook: scheme + host + last 4 characters. Never the path/query. */
export function maskWebhookUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const tail = raw.slice(-4);
    return `${url.protocol}//${url.hostname}/…${tail}`;
  } catch {
    return "…";
  }
}

const EMAIL_RE = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]{2,}$/;
/** One plain address (no display name, no list): it becomes the SMTP "to" of a personal alert. */
export function isValidEmail(value: unknown): value is string {
  return typeof value === "string" && value.length >= 3 && value.length <= 254 && EMAIL_RE.test(value);
}
