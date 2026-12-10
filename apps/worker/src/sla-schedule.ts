// Scheduling helpers for emailed SLA reports. Pure, so the "when does it run next" rule is unit-tested.
import type { RangePreset } from "./sla-math.js";

export type Cadence = "weekly" | "monthly";
export const isCadence = (v: unknown): v is Cadence => v === "weekly" || v === "monthly";
export const cadencePreset = (c: Cadence): RangePreset => (c === "weekly" ? "week" : "month");
export const SEND_HOUR_UTC = 7;

/** Next run strictly after `from`: weekly = next Monday 07:00 UTC, monthly = the 1st of next month 07:00 UTC. */
export function nextRunAfter(cadence: Cadence, from: Date): Date {
  if (cadence === "weekly") {
    const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), SEND_HOUR_UTC));
    if (d.getUTCDay() === 1 && d.getTime() > from.getTime()) return d; // Monday before 07:00 still counts
    const add = (1 - d.getUTCDay() + 7) % 7 || 7; // days until the next Monday
    return new Date(d.getTime() + add * 86_400_000);
  }
  const thisMonth = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1, SEND_HOUR_UTC));
  return thisMonth.getTime() > from.getTime() ? thisMonth : new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1, SEND_HOUR_UTC));
}

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
/** Splits on commas / semicolons / whitespace, lowercases, de-duplicates. Error string when empty, >20, or any entry is not an email. */
export function parseRecipients(raw: unknown): { recipients: string[] } | { error: string } {
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[\s,;]+/) : null;
  if (!list) return { error: "Recipients must be a list of email addresses." };
  const out = [...new Set(list.map((r) => r.trim().toLowerCase()).filter(Boolean))];
  if (out.length === 0) return { error: "Add at least one recipient." };
  if (out.length > 20) return { error: "At most 20 recipients." };
  const bad = out.find((r) => !EMAIL_RE.test(r) || r.length > 254);
  return bad ? { error: `"${bad}" is not a valid email address.` } : { recipients: out };
}
