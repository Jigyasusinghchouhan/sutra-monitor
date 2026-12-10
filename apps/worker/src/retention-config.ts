// Retention policy: code defaults (the long-standing hardcoded values / RETENTION_* env), optional admin overrides stored in
// system_settings('retention'). Pure module (no imports) so the web app and the worker share one validation.

export type RetentionKey =
  | "rawResultsDays" | "rollupDays" | "resultKeysDays" | "ephemeralDays" | "notificationsDays"
  | "auditLogDays" | "loginAttemptsDays" | "statusEventsDays" | "metricsDays" | "logsDays";

export const RETENTION_META: Record<RetentionKey, { label: string; min: number; max: number; help: string }> = {
  rawResultsDays: { label: "Raw check results", min: 1, max: 90, help: "Whole daily partitions older than this are dropped. Dominant storage cost." },
  rollupDays: { label: "Hourly rollups (uptime/latency history)", min: 30, max: 1500, help: "Every uptime and status query reads these." },
  resultKeysDays: { label: "Result de-dup keys", min: 2, max: 30, help: "Must exceed the longest agent retry window." },
  ephemeralDays: { label: "Log requests and agent commands", min: 1, max: 90, help: "" },
  notificationsDays: { label: "Delivered notifications", min: 30, max: 1500, help: "Sent / skipped / exhausted rows only." },
  auditLogDays: { label: "Audit log", min: 400, max: 3650, help: "Cannot go below 400 days: the database trigger refuses earlier purges." },
  loginAttemptsDays: { label: "Login attempts", min: 7, max: 365, help: "Throttling only needs the last 30 days." },
  statusEventsDays: { label: "Status events", min: 1, max: 90, help: "" },
  metricsDays: { label: "Server resource metrics", min: 1, max: 365, help: "" },
  logsDays: { label: "Ingested logs", min: 1, max: 90, help: "Whole daily partitions older than this are dropped." },
};

export type RetentionPolicy = Record<RetentionKey, number>;

const envNum = (name: string, fallback: number) => { const n = Number(process.env[name]); return process.env[name] !== undefined && Number.isFinite(n) ? n : fallback; };

/** Built-in defaults (env-overridable, as before this setting existed). */
export const RETENTION_DEFAULTS: RetentionPolicy = {
  rawResultsDays: envNum("RETENTION_RAW_RESULTS_DAYS", 3),
  rollupDays: envNum("RETENTION_ROLLUP_DAYS", 400),
  resultKeysDays: 3,
  ephemeralDays: 7,
  notificationsDays: envNum("RETENTION_NOTIFICATIONS_DAYS", 180),
  auditLogDays: Math.max(400, envNum("RETENTION_AUDIT_DAYS", 400)),
  loginAttemptsDays: envNum("RETENTION_LOGIN_ATTEMPTS_DAYS", 30),
  statusEventsDays: 7,
  metricsDays: envNum("RETENTION_METRICS_DAYS", 30),
  logsDays: envNum("RETENTION_LOGS_DAYS", 7),
};

export const RETENTION_KEYS = Object.keys(RETENTION_META) as RetentionKey[];

/** Validates a (partial) override object. Returns the cleaned overrides or an error message; never throws. */
export function validateRetentionOverrides(input: unknown): { ok: true; value: Partial<RetentionPolicy> } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: "Expected an object of retention values." };
  const out: Partial<RetentionPolicy> = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!(key in RETENTION_META)) return { ok: false, error: `Unknown retention setting: ${key}.` };
    const meta = RETENTION_META[key as RetentionKey];
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < meta.min || raw > meta.max) {
      return { ok: false, error: `${meta.label} must be a whole number of days between ${meta.min} and ${meta.max}.` };
    }
    out[key as RetentionKey] = raw;
  }
  return { ok: true, value: out };
}

/** Effective policy = defaults overlaid with valid stored overrides (invalid stored values are ignored, never crash the worker). */
export function effectiveRetention(stored: unknown): RetentionPolicy {
  const policy = { ...RETENTION_DEFAULTS };
  if (typeof stored !== "object" || stored === null) return policy;
  for (const key of RETENTION_KEYS) {
    const raw = (stored as Record<string, unknown>)[key];
    const meta = RETENTION_META[key];
    if (typeof raw === "number" && Number.isInteger(raw) && raw >= meta.min && raw <= meta.max) policy[key] = raw;
  }
  return policy;
}
