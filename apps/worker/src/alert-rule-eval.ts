import type { PoolClient } from "pg";

// Alert-rule evaluation (no I/O): shared by the worker (live evaluation) and the web preview endpoint (24 h replay).
// Series are 1-minute bucket averages, ascending by time.

export type MetricPoint = { t: number; v: number }; // t = epoch ms

export type RuleCondition =
  | { kind: "threshold"; op: ">" | ">=" | "<" | "<=" | "="; value: number }
  | { kind: "no_data"; minutes: number }
  | { kind: "change"; pct: number; direction: "increase" | "decrease" | "any"; windowMinutes: number };

export type RuleSpec = { condition: RuleCondition; durationMinutes: number };
export type Evaluation = { firing: boolean; value: number | null; reason: string };

export const BUILTIN_METRICS = ["cpu", "memory", "disk"] as const;
export const SCOPE_KINDS = ["all", "tag", "server"] as const;
export const SEVERITIES = ["info", "warning", "critical"] as const;
const OPS = [">", ">=", "<", "<=", "="] as const;
const MIN = 60_000;
/** Newest sample older than this means the agent is not reporting: threshold/change rules cannot be judged ("unknown", never "ok"). */
export const STALE_AFTER_MS = 3 * MIN;

export const isBuiltinMetric = (m: string) => (BUILTIN_METRICS as readonly string[]).includes(m);
export const isCustomMetric = (m: string) => /^custom:[A-Za-z0-9_.\-:/ ]{1,120}$/.test(m);
export const customMetricName = (m: string) => m.slice("custom:".length);

function holds(op: string, v: number, threshold: number): boolean {
  switch (op) {
    case ">": return v > threshold;
    case ">=": return v >= threshold;
    case "<": return v < threshold;
    case "<=": return v <= threshold;
    default: return Math.abs(v - threshold) < 1e-9;
  }
}

/** How far back of "now" the evaluator needs points for this rule (the worker/preview use it to size the query). */
export function lookbackMinutes(rule: RuleSpec): number {
  const c = rule.condition;
  if (c.kind === "no_data") return c.minutes;
  if (c.kind === "change") return c.windowMinutes * 2;
  return Math.max(rule.durationMinutes, 1) + 3;
}

export function describeCondition(metric: string, rule: RuleSpec): string {
  const c = rule.condition;
  const label = metric.startsWith("custom:") ? customMetricName(metric) : metric;
  const unit = isBuiltinMetric(metric) ? "%" : "";
  if (c.kind === "no_data") return `${label}: no data for ${c.minutes} min`;
  if (c.kind === "change") return `${label} ${c.direction === "increase" ? "rose" : c.direction === "decrease" ? "fell" : "changed"} by ${c.pct}% vs the previous ${c.windowMinutes} min`;
  return `${label} ${c.op} ${c.value}${unit}${rule.durationMinutes > 0 ? ` for ${rule.durationMinutes} min` : ""}`;
}

/** Evaluates a rule at `nowMs`. `points` may extend beyond the needed lookback and may be in the future of `nowMs` (replay): both are ignored.
 * `lastPointMs` overrides the newest-sample time (used when only a bounded window of points was loaded). */
export function evaluateRule(rule: RuleSpec, points: MetricPoint[], nowMs: number, lastPointMs?: number | null): Evaluation {
  const c = rule.condition;
  const upto = points.filter((p) => p.t <= nowMs);
  const newest = lastPointMs !== undefined && lastPointMs !== null && lastPointMs <= nowMs ? lastPointMs : upto.length ? upto[upto.length - 1].t : null;

  if (c.kind === "no_data") {
    if (newest === null) return { firing: false, value: null, reason: "no samples yet" };
    const silentMin = (nowMs - newest) / MIN;
    return { firing: silentMin >= c.minutes, value: Math.round(silentMin * 10) / 10, reason: `last sample ${Math.round(silentMin)} min ago` };
  }
  if (newest === null || nowMs - newest > STALE_AFTER_MS) return { firing: false, value: null, reason: "no recent data" };

  if (c.kind === "threshold") {
    const latest = upto[upto.length - 1];
    if (!latest) return { firing: false, value: null, reason: "no recent data" };
    const need = rule.durationMinutes * MIN;
    const windowStart = nowMs - need;
    // Samples are bucketed by their start minute, so with duration 0 the latest bucket is always judged (it is older than `nowMs`).
    const inWindow = need === 0 ? [latest] : upto.filter((p) => p.t >= windowStart);
    if (inWindow.length === 0) return { firing: false, value: null, reason: "no recent data" };
    // The series must actually cover the duration: a rule "for 10 min" cannot fire off 2 minutes of history.
    const covered = need === 0 || upto[0].t <= windowStart + 2 * MIN;
    const allHold = inWindow.every((p) => holds(c.op, p.v, c.value));
    return { firing: covered && allHold, value: latest.v, reason: covered ? (allHold ? "condition held for the whole duration" : "condition not met") : "not enough history to cover the duration" };
  }

  // change: average of the last window vs the window before it
  const w = c.windowMinutes * MIN;
  const cur = upto.filter((p) => p.t > nowMs - w);
  const prev = upto.filter((p) => p.t > nowMs - 2 * w && p.t <= nowMs - w);
  if (cur.length === 0 || prev.length === 0) return { firing: false, value: null, reason: "not enough data in both windows" };
  const avg = (xs: MetricPoint[]) => xs.reduce((s, p) => s + p.v, 0) / xs.length;
  const a = avg(cur), b = avg(prev);
  const pct = Math.abs(b) < 1e-9 ? (Math.abs(a) < 1e-9 ? 0 : a > 0 ? Infinity : -Infinity) : ((a - b) / Math.abs(b)) * 100;
  const hit = c.direction === "increase" ? pct >= c.pct : c.direction === "decrease" ? pct <= -c.pct : Math.abs(pct) >= c.pct;
  return { firing: hit, value: Number.isFinite(pct) ? Math.round(pct * 10) / 10 : null, reason: `current avg ${a.toFixed(1)} vs previous ${b.toFixed(1)}` };
}

export type FiringWindow = { startMs: number; endMs: number; peak: number | null; ongoing: boolean };

/** Replays the rule over [fromMs, toMs] in `stepMs` steps and returns each contiguous firing window ("would have fired"). */
export function replayRule(rule: RuleSpec, points: MetricPoint[], fromMs: number, toMs: number, stepMs = MIN): FiringWindow[] {
  const windows: FiringWindow[] = [];
  let open: FiringWindow | null = null;
  const lookback = lookbackMinutes(rule) * MIN + 2 * MIN;
  let lo = 0;
  for (let t = fromMs; t <= toMs; t += stepMs) {
    while (lo < points.length && points[lo].t < t - lookback) lo++;
    let hi = lo;
    while (hi < points.length && points[hi].t <= t) hi++;
    const ev = evaluateRule(rule, points.slice(lo, hi), t);
    if (ev.firing) {
      if (!open) { open = { startMs: t, endMs: t, peak: ev.value, ongoing: false }; windows.push(open); }
      open.endMs = t;
      if (ev.value !== null && (open.peak === null || Math.abs(ev.value) > Math.abs(open.peak))) open.peak = ev.value;
    } else open = null;
  }
  if (open && open.endMs >= toMs - stepMs) open.ongoing = true;
  return windows;
}

export type RuleInput = {
  name: string; enabled: boolean; metric: string;
  scope: { kind: "all" } | { kind: "tag"; tag: string } | { kind: "server"; serverId: string };
  condition: RuleCondition; durationMinutes: number; severity: (typeof SEVERITIES)[number];
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const int = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);

/** Validates and normalises untrusted rule JSON (create, update and preview share it). */
export function validateRuleInput(body: unknown): { ok: true; value: RuleInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 120) return { ok: false, error: "Name must be 1-120 characters." };
  const metric = typeof b.metric === "string" ? b.metric : "";
  if (!isBuiltinMetric(metric) && !isCustomMetric(metric)) return { ok: false, error: "Metric must be cpu, memory, disk or custom:<metric name>." };
  const s = (b.scope ?? { kind: "all" }) as Record<string, unknown>;
  let scope: RuleInput["scope"];
  if (s.kind === "all") scope = { kind: "all" };
  else if (s.kind === "tag") {
    const tag = typeof s.tag === "string" ? s.tag.trim() : "";
    if (!tag || tag.length > 60) return { ok: false, error: "Tag scope needs a tag (up to 60 characters)." };
    scope = { kind: "tag", tag };
  } else if (s.kind === "server") {
    if (typeof s.serverId !== "string" || !UUID_RE.test(s.serverId)) return { ok: false, error: "Server scope needs a server id." };
    scope = { kind: "server", serverId: s.serverId };
  } else return { ok: false, error: "Scope must be all, tag or server." };

  const c = (b.condition ?? {}) as Record<string, unknown>;
  let condition: RuleCondition;
  let durationMinutes = 0;
  if (c.kind === "threshold") {
    if (!(OPS as readonly unknown[]).includes(c.op)) return { ok: false, error: "Operator must be >, >=, <, <= or =." };
    if (typeof c.value !== "number" || !Number.isFinite(c.value)) return { ok: false, error: "Threshold must be a number." };
    if (isBuiltinMetric(metric) && (c.value < 0 || c.value > 100)) return { ok: false, error: "Percent thresholds must be between 0 and 100." };
    condition = { kind: "threshold", op: c.op as ">", value: c.value };
    const d = b.durationMinutes === undefined ? 0 : int(b.durationMinutes, 0, 1440);
    if (d === null) return { ok: false, error: "Duration must be a whole number of minutes between 0 and 1440." };
    durationMinutes = d;
  } else if (c.kind === "no_data") {
    const minutes = int(c.minutes, 1, 1440);
    if (minutes === null) return { ok: false, error: "No-data minutes must be a whole number between 1 and 1440." };
    condition = { kind: "no_data", minutes };
  } else if (c.kind === "change") {
    if (typeof c.pct !== "number" || !Number.isFinite(c.pct) || c.pct <= 0 || c.pct > 10_000) return { ok: false, error: "Change percent must be greater than 0." };
    if (c.direction !== "increase" && c.direction !== "decrease" && c.direction !== "any") return { ok: false, error: "Direction must be increase, decrease or any." };
    const windowMinutes = int(c.windowMinutes, 1, 720);
    if (windowMinutes === null) return { ok: false, error: "Comparison window must be a whole number of minutes between 1 and 720." };
    condition = { kind: "change", pct: c.pct, direction: c.direction, windowMinutes };
  } else return { ok: false, error: "Condition must be threshold, no_data or change." };

  const severity = b.severity === undefined ? "warning" : b.severity;
  if (!(SEVERITIES as readonly unknown[]).includes(severity)) return { ok: false, error: "Severity must be info, warning or critical." };
  return { ok: true, value: { name, enabled: b.enabled !== false, metric, scope, condition, durationMinutes, severity: severity as RuleInput["severity"] } };
}

// ---- Data access (query helpers shared by the worker and the web preview; type-only imports keep this file loadable from both) ----
export type RuleRow = {
  id: string; name: string; enabled: boolean; metric: string; scopeKind: "all" | "tag" | "server"; scopeTag: string | null; scopeServerId: string | null;
  condition: RuleCondition; durationMinutes: number; severity: "info" | "warning" | "critical";
};
export type TargetServer = { id: string; displayName: string };

export const RULE_COLUMNS = `id, name, enabled, metric, scope_kind AS "scopeKind", scope_tag AS "scopeTag", scope_server_id AS "scopeServerId", condition, duration_minutes AS "durationMinutes", severity`;

/** Servers a rule applies to (live servers only: pending/revoked ones have nothing to evaluate). */
export async function resolveTargets(db: Pick<PoolClient, "query">, rule: Pick<RuleRow, "scopeKind" | "scopeTag" | "scopeServerId">): Promise<TargetServer[]> {
  const base = `SELECT id, display_name AS "displayName" FROM servers WHERE revoked_at IS NULL AND status IN ('active', 'stale')`;
  if (rule.scopeKind === "server") return (await db.query(`${base} AND id = $1`, [rule.scopeServerId])).rows;
  if (rule.scopeKind === "tag") return (await db.query(`${base} AND $1 = ANY(tags) ORDER BY display_name`, [rule.scopeTag])).rows;
  return (await db.query(`${base} ORDER BY display_name`)).rows;
}

/** 1-minute bucket averages for one server since `sinceMs`, from resource metrics or custom metric series attached to that server. */
export async function loadSeries(db: Pick<PoolClient, "query">, metric: string, serverId: string, sinceMs: number, untilMs?: number): Promise<{ points: MetricPoint[]; lastMs: number | null }> {
  const since = new Date(sinceMs), until = new Date(untilMs ?? Date.now() + 60_000);
  let rows: Array<{ t: Date; v: string | number | null }>;
  let last: Date | null;
  if (isCustomMetric(metric)) {
    const name = customMetricName(metric);
    rows = (await db.query(
      `SELECT date_trunc('minute', p.ts) AS t, avg(p.value) AS v FROM custom_metric_points p JOIN custom_metric_series s ON s.id = p.series_id
       WHERE s.name = $1 AND (s.server_id = $2 OR s.source = $3) AND p.ts >= $4 AND p.ts < $5 GROUP BY 1 ORDER BY 1`, [name, serverId, `server:${serverId}`, since, until])).rows;
    last = (await db.query(`SELECT max(last_at) AS m FROM custom_metric_series WHERE name = $1 AND (server_id = $2 OR source = $3)`, [name, serverId, `server:${serverId}`])).rows[0]?.m ?? null;
  } else {
    const column = metric === "cpu" ? "cpu_percent" : metric === "memory" ? "mem_percent" : "disk_percent";
    rows = (await db.query(
      `SELECT date_trunc('minute', recorded_at) AS t, avg(${column}) AS v FROM server_resource_metrics
       WHERE server_id = $1 AND recorded_at >= $2 AND recorded_at < $3 AND ${column} IS NOT NULL GROUP BY 1 ORDER BY 1`, [serverId, since, until])).rows;
    last = (await db.query(`SELECT max(recorded_at) AS m FROM server_resource_metrics WHERE server_id = $1 AND ${column} IS NOT NULL`, [serverId])).rows[0]?.m ?? null;
  }
  // Buckets are labelled by their start minute.
  const points = rows.filter((r) => r.v !== null).map((r) => ({ t: new Date(r.t).getTime(), v: Number(r.v) }));
  return { points, lastMs: last ? new Date(last).getTime() : null };
}

