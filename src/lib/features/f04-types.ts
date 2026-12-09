/** F04 snooze — shared types for the snooze API, the worker semantics and the UI (kept out of src/lib/api-types.ts on purpose). */
export const SNOOZE_MINUTES = [15, 60, 240, 1440] as const;
export type SnoozeMinutes = (typeof SNOOZE_MINUTES)[number];

export function isSnoozeMinutes(value: unknown): value is SnoozeMinutes {
  return typeof value === "number" && (SNOOZE_MINUTES as readonly number[]).includes(value);
}

/** Response body (inside the ok() envelope) of POST/DELETE /api/checks/{id}/snooze. snoozedUntil is null after an unsnooze. */
export type SnoozeResponse = { checkId: string; snoozedUntil: string | null; snoozedBy: string | null };

/** The field the read paths add to a check/incident row: an ISO timestamp, omitted (undefined) when the check was never snoozed or was unsnoozed, so unsnoozed payloads are unchanged. A past value means "no longer snoozed". */
export type WithSnooze = { snoozedUntil?: string | null };

/** True while the snooze is in effect (same rule as the worker: snoozed_until > now()). */
export function isSnoozed(snoozedUntil: string | null | undefined, now: number = Date.now()): boolean {
  if (!snoozedUntil) return false;
  const t = new Date(snoozedUntil).getTime();
  return Number.isFinite(t) && t > now;
}
