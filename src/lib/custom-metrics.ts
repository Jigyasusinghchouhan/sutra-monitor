// Pure logic for custom metrics: validation, tag canonicalisation, query parsing, Prometheus exposition.
// No server-only imports: unit-tested and safe to import from client code.

export const METRIC_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_.:-]{0,127}$/;
export const TAG_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;
export const MAX_POINTS_PER_BATCH = 500;
export const MAX_BODY_BYTES = 256_000;
export const MAX_TAGS = 10;
export const MAX_TAG_VALUE_LEN = 64;
export const MAX_SERIES_PER_SOURCE = 5000;
export const MAX_PAST_MS = 7 * 86400_000;
export const MAX_FUTURE_MS = 5 * 60_000;
export const MAX_QUERY_BUCKETS = 1000;
export const MAX_RANGE_MS = 30 * 86400_000;

export type MetricPoint = { name: string; value: number; tags: Record<string, string>; ts: Date };
export type ParseResult = { ok: true; points: MetricPoint[] } | { ok: false; errors: string[] };

const TAG_VALUE_RE = /^[\x20-\x7e]*$/; // printable ASCII only: keeps labels safe for exposition formats

/** Stable key for a tag set (sorted, JSON). Equal tag sets always give equal keys. */
export function tagsKey(tags: Record<string, string>): string {
  return JSON.stringify(Object.keys(tags).sort().map((k) => [k, tags[k]]));
}

function parseTags(raw: unknown, where: string, errors: string[]): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) { errors.push(`${where}: tags must be an object of string values`); return {}; }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_TAGS) errors.push(`${where}: at most ${MAX_TAGS} tags`);
  const out: Record<string, string> = {};
  for (const [k, v] of entries.slice(0, MAX_TAGS)) {
    if (!TAG_KEY_RE.test(k)) errors.push(`${where}: invalid tag name "${k.slice(0, 40)}"`);
    else if (typeof v !== "string" || v.length > MAX_TAG_VALUE_LEN || !TAG_VALUE_RE.test(v)) errors.push(`${where}: tag "${k}" must be a printable string up to ${MAX_TAG_VALUE_LEN} characters`);
    else out[k] = v;
  }
  return out;
}

function parseTimestamp(raw: unknown, now: number, where: string, errors: string[]): Date {
  if (raw === undefined || raw === null) return new Date(now);
  let ms: number;
  if (typeof raw === "number" && Number.isFinite(raw)) ms = raw < 1e11 ? raw * 1000 : raw; // seconds or milliseconds
  else if (typeof raw === "string" && raw.length <= 40 && !Number.isNaN(Date.parse(raw))) ms = Date.parse(raw);
  else { errors.push(`${where}: timestamp must be epoch seconds/milliseconds or an ISO-8601 string`); return new Date(now); }
  if (ms < now - MAX_PAST_MS || ms > now + MAX_FUTURE_MS) errors.push(`${where}: timestamp outside the accepted window (7 days back, 5 minutes ahead)`);
  return new Date(ms);
}

/** Strict validation of an ingest body: a bare array or { metrics: [...] }. Any invalid point rejects the whole batch. */
export function parseIngestBody(body: unknown, now = Date.now()): ParseResult {
  const list = Array.isArray(body) ? body : (body && typeof body === "object" ? (body as { metrics?: unknown }).metrics : undefined);
  if (!Array.isArray(list)) return { ok: false, errors: ["Body must be an array of points or { \"metrics\": [...] }."] };
  if (list.length === 0) return { ok: false, errors: ["At least one point is required."] };
  if (list.length > MAX_POINTS_PER_BATCH) return { ok: false, errors: [`At most ${MAX_POINTS_PER_BATCH} points per batch.`] };
  const errors: string[] = [];
  const points: MetricPoint[] = [];
  list.forEach((item, i) => {
    const where = `metrics[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) { errors.push(`${where}: must be an object`); return; }
    const p = item as Record<string, unknown>;
    if (typeof p.name !== "string" || !METRIC_NAME_RE.test(p.name)) errors.push(`${where}: invalid metric name`);
    if (typeof p.value !== "number" || !Number.isFinite(p.value)) errors.push(`${where}: value must be a finite number`);
    const tags = parseTags(p.tags, where, errors);
    const ts = parseTimestamp(p.timestamp, now, where, errors);
    if (typeof p.name === "string" && typeof p.value === "number") points.push({ name: p.name, value: p.value, tags, ts });
  });
  return errors.length ? { ok: false, errors: errors.slice(0, 10) } : { ok: true, points };
}

/** Lenient parse for the agent heartbeat `metrics` field: invalid entries are dropped (and counted), never fatal. */
export function parseAgentMetrics(raw: unknown, now = Date.now()): { points: MetricPoint[]; dropped: number } {
  if (!Array.isArray(raw)) return { points: [], dropped: raw === undefined ? 0 : 1 };
  const points: MetricPoint[] = [];
  let dropped = 0;
  for (const item of raw.slice(0, MAX_POINTS_PER_BATCH)) {
    const r = parseIngestBody([item], now);
    if (r.ok) points.push(r.points[0]); else dropped += 1;
  }
  return { points, dropped: dropped + Math.max(0, raw.length - MAX_POINTS_PER_BATCH) };
}

export const AGGREGATIONS = ["avg", "min", "max", "sum", "p95"] as const;
export type Aggregation = (typeof AGGREGATIONS)[number];

/** Fixed SQL fragments only (never interpolate user input). */
export const AGG_SQL: Record<Aggregation, string> = {
  avg: "avg(p.value)",
  min: "min(p.value)",
  max: "max(p.value)",
  sum: "sum(p.value)",
  p95: "percentile_cont(0.95) WITHIN GROUP (ORDER BY p.value)",
};

const RANGES: Record<string, number> = { "15m": 900_000, "1h": 3600_000, "6h": 6 * 3600_000, "24h": 86400_000, "7d": 7 * 86400_000, "30d": 30 * 86400_000 };

export type MetricQuery = { name: string; tags: Record<string, string>; from: Date; to: Date; stepSec: number; agg: Aggregation };

/** "k:v,k2:v2" tag filter (also accepts k=v). */
export function parseTagFilter(raw: string | null): { tags: Record<string, string> } | { error: string } {
  const tags: Record<string, string> = {};
  if (!raw) return { tags };
  const parts = raw.split(",").filter(Boolean);
  if (parts.length > MAX_TAGS) return { error: `At most ${MAX_TAGS} tag filters.` };
  for (const part of parts) {
    const m = part.match(/^([^:=]+)[:=](.*)$/);
    if (!m || !TAG_KEY_RE.test(m[1]) || m[2].length > MAX_TAG_VALUE_LEN) return { error: `Invalid tag filter "${part.slice(0, 40)}"; use key:value.` };
    tags[m[1]] = m[2];
  }
  return { tags };
}

export function parseMetricQuery(params: URLSearchParams, now = Date.now()): { query: MetricQuery } | { error: string } {
  const name = params.get("name") ?? "";
  if (!METRIC_NAME_RE.test(name)) return { error: "A valid metric name is required." };
  const tagsResult = parseTagFilter(params.get("tags"));
  if ("error" in tagsResult) return tagsResult;
  const agg = (params.get("agg") ?? "avg") as Aggregation;
  if (!AGGREGATIONS.includes(agg)) return { error: `agg must be one of ${AGGREGATIONS.join(", ")}.` };
  let from: number, to: number;
  const fromRaw = params.get("from"), toRaw = params.get("to");
  if (fromRaw || toRaw) {
    to = toRaw ? Date.parse(toRaw) : now;
    from = fromRaw ? Date.parse(fromRaw) : to - RANGES["1h"];
    if (Number.isNaN(from) || Number.isNaN(to)) return { error: "from/to must be ISO-8601 timestamps." };
  } else {
    const range = params.get("range") ?? "1h";
    if (!RANGES[range]) return { error: `range must be one of ${Object.keys(RANGES).join(", ")}.` };
    to = now; from = now - RANGES[range];
  }
  if (from >= to) return { error: "from must be before to." };
  if (to - from > MAX_RANGE_MS) return { error: "Range is limited to 30 days." };
  const minStep = Math.max(1, Math.ceil((to - from) / 1000 / MAX_QUERY_BUCKETS));
  let stepSec = minStep;
  const stepRaw = params.get("step");
  if (stepRaw !== null) {
    const s = Number(stepRaw);
    if (!Number.isInteger(s) || s < 1 || s > 86400) return { error: "step must be a whole number of seconds (1-86400)." };
    if (s < minStep) return { error: `step too small for this range (minimum ${minStep}s, at most ${MAX_QUERY_BUCKETS} buckets).` };
    stepSec = s;
  }
  return { query: { name, tags: tagsResult.tags, from: new Date(from), to: new Date(to), stepSec, agg } };
}

// ---- Prometheus text exposition ----

export function promName(name: string): string {
  const s = name.replace(/[^a-zA-Z0-9_:]/g, "_");
  return /^[a-zA-Z_:]/.test(s) ? s : `_${s}`;
}
export function promLabelName(name: string): string { return promName(name).replace(/:/g, "_"); }
export function promEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}
export function promLine(metric: string, labels: Record<string, string>, value: number, tsMs?: number): string {
  const l = Object.entries(labels).map(([k, v]) => `${promLabelName(k)}="${promEscape(v)}"`).join(",");
  return `${metric}${l ? `{${l}}` : ""} ${Number.isFinite(value) ? value : "NaN"}${tsMs ? ` ${tsMs}` : ""}`;
}

export type PromFleet = { servers: Array<{ id: string; name: string; environment: string | null; up: boolean; heartbeatAgeSec: number | null }>; openIncidents: Array<{ severity: string; count: number }> };
export type PromCustom = Array<{ name: string; tags: Record<string, string>; value: number; atMs: number; source: string }>;

export function renderPrometheus(fleet: PromFleet, custom: PromCustom): string {
  const out: string[] = [];
  out.push("# HELP sutra_server_up 1 if the server's agent has reported a heartbeat recently.", "# TYPE sutra_server_up gauge");
  for (const s of fleet.servers) out.push(promLine("sutra_server_up", { server: s.name, server_id: s.id, environment: s.environment ?? "" }, s.up ? 1 : 0));
  out.push("# HELP sutra_server_heartbeat_age_seconds Seconds since the last heartbeat.", "# TYPE sutra_server_heartbeat_age_seconds gauge");
  for (const s of fleet.servers) if (s.heartbeatAgeSec !== null) out.push(promLine("sutra_server_heartbeat_age_seconds", { server: s.name, server_id: s.id }, s.heartbeatAgeSec));
  out.push("# HELP sutra_servers_total Monitored servers.", "# TYPE sutra_servers_total gauge", promLine("sutra_servers_total", {}, fleet.servers.length));
  out.push("# HELP sutra_incidents_open Open or acknowledged incidents by severity.", "# TYPE sutra_incidents_open gauge");
  for (const i of fleet.openIncidents) out.push(promLine("sutra_incidents_open", { severity: i.severity }, i.count));
  // Custom metrics: latest value per series, as gauges. Two series that sanitise to the same name get one TYPE line.
  const seen = new Set<string>();
  for (const c of custom) {
    const metric = `sutra_custom_${promName(c.name)}`;
    if (!seen.has(metric)) { seen.add(metric); out.push(`# TYPE ${metric} gauge`); }
    out.push(promLine(metric, { ...c.tags, source: c.source }, c.value, c.atMs));
  }
  return out.join("\n") + "\n";
}
