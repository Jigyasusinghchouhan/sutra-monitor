/**
 * Per-check false-alert reduction settings (migration 049). All optional; absent/null keeps the previous behaviour.
 *   failureThreshold      consecutive failed results before an incident opens (existing setting; default 2)
 *   retryIntervalSec      re-probe a failing check at this shorter interval until the threshold is reached
 *   confirmations         extra immediate re-probes (0-3) that must also fail before a failure is recorded
 *   flapCooldownMinutes   per-check flap-damping window: a new incident within this long after the previous one
 *                         resolved has its external notices deferred (null = use the global setting)
 */
export type Reliability = { retryIntervalSec: number | null; confirmations: number; flapCooldownMinutes: number | null };
export type ReliabilityPatch = Partial<Reliability>;

export const RELIABILITY_DEFAULTS: Reliability = { retryIntervalSec: null, confirmations: 0, flapCooldownMinutes: null };

function intOrNull(value: unknown): number | null | undefined {
  if (value === null || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : undefined;
}

/** Validates whichever reliability fields are present in `body`. Returns only the fields that were supplied. */
export function parseReliability(body: Record<string, unknown> | null | undefined): { ok: true; values: ReliabilityPatch } | { ok: false; error: string } {
  const values: ReliabilityPatch = {};
  if (!body) return { ok: true, values };
  if (body.retryIntervalSec !== undefined) {
    const n = intOrNull(body.retryIntervalSec);
    if (n === undefined || (n !== null && (n < 5 || n > 3600))) return { ok: false, error: "Retry interval must be between 5 and 3600 seconds (or empty)." };
    values.retryIntervalSec = n;
  }
  if (body.confirmations !== undefined) {
    const n = intOrNull(body.confirmations) ?? 0;
    if (body.confirmations !== null && intOrNull(body.confirmations) === undefined) return { ok: false, error: "Confirmations must be a whole number from 0 to 3." };
    if (n < 0 || n > 3) return { ok: false, error: "Confirmations must be a whole number from 0 to 3." };
    values.confirmations = n;
  }
  if (body.flapCooldownMinutes !== undefined) {
    const n = intOrNull(body.flapCooldownMinutes);
    if (n === undefined || (n !== null && (n < 0 || n > 1440))) return { ok: false, error: "Flap cooldown must be between 0 and 1440 minutes (or empty to use the global setting)." };
    values.flapCooldownMinutes = n;
  }
  return { ok: true, values };
}

/** SQL column for each reliability field (used to build INSERT/UPDATE statements without string-concatenating input). */
export const RELIABILITY_COLUMNS: Record<keyof Reliability, string> = {
  retryIntervalSec: "retry_interval_sec",
  confirmations: "confirmations",
  flapCooldownMinutes: "flap_cooldown_minutes",
};
