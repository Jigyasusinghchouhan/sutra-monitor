// Log management: pure logic shared by the ingest/search routes, the /logs page and tests. No server-only imports.

export const LOG_LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const LOG_LIMITS = {
  maxBodyBytes: 2_000_000,
  maxBatch: 1000,
  maxMessage: 8192,
  maxService: 128,
  maxHost: 255,
  maxTags: 20,
  maxTagKey: 64,
  maxTagValue: 256,
  maxAgeMs: 3 * 86400_000,
  maxFutureMs: 5 * 60_000,
  maxSearchRangeMs: 31 * 86400_000,
  maxPageSize: 500,
  defaultPageSize: 100,
  batchesPerMinute: 120,
} as const;

export type LogEntryInput = { ts: string; level: LogLevel; message: string; service: string; host: string; tags: Record<string, string> };

const LEVEL_ALIASES: Record<string, LogLevel> = {
  trace: "trace", debug: "debug", dbg: "debug", info: "info", information: "info", notice: "info", warn: "warn", warning: "warn",
  error: "error", err: "error", critical: "fatal", crit: "fatal", alert: "fatal", emerg: "fatal", emergency: "fatal", fatal: "fatal", panic: "fatal",
};

export function normalizeLevel(value: unknown): LogLevel {
  if (typeof value === "string") return LEVEL_ALIASES[value.trim().toLowerCase()] ?? "info";
  if (typeof value === "number") { // syslog severity 0-7
    if (value <= 2) return "fatal"; if (value === 3) return "error"; if (value === 4) return "warn"; if (value <= 6) return "info"; return "debug";
  }
  return "info";
}

const SECRET_KEY = "pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth(?:orization)?|credential|session(?:id)?|cookie";
const REDACTIONS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[REDACTED PRIVATE KEY]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, "[REDACTED JWT]"],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED AWS KEY]"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9]{20,})\b/g, "[REDACTED TOKEN]"],
  [/(:\/\/[^\s:/@]+:)[^\s@/]+(@)/g, "$1[REDACTED]$2"],
  // "password": "x"  /  password=x  /  password: x  (value runs to the next quote, whitespace, comma or ampersand)
  [new RegExp(`(["']?[\\w.-]*(?:${SECRET_KEY})[\\w.-]*["']?\\s*[:=]\\s*)(?:"[^"]*"|'[^']*'|[^\\s,;&"']+)`, "gi"), "$1[REDACTED]"],
];

export function redactMessage(text: string): string {
  let out = text;
  for (const [pattern, replacement] of REDACTIONS) out = out.replace(pattern, replacement);
  return out;
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);

/** Accepts ISO strings, epoch seconds or epoch milliseconds. Returns epoch ms or null. */
export function parseTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  if (typeof value === "string" && value.trim()) {
    if (/^\d+(\.\d+)?$/.test(value.trim())) return parseTimestamp(Number(value));
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

export type IngestResult = { entries: LogEntryInput[]; rejected: number; errors: string[] };

/** Validates a batch body ({ lines: [...] } or a bare array). A bad line is dropped and counted, never failing the batch. */
export function parseIngestBatch(body: unknown, opts: { defaultHost: string; now?: number }): IngestResult | { fatal: string } {
  const now = opts.now ?? Date.now();
  const lines = Array.isArray(body) ? body : (body && typeof body === "object" ? (body as { lines?: unknown }).lines : undefined);
  if (!Array.isArray(lines)) return { fatal: "Body must be a JSON array or { lines: [...] }." };
  if (lines.length === 0) return { fatal: "At least one log line is required." };
  if (lines.length > LOG_LIMITS.maxBatch) return { fatal: `At most ${LOG_LIMITS.maxBatch} lines per batch.` };
  const batchDefaults = !Array.isArray(body) && body && typeof body === "object" ? body as { service?: unknown; host?: unknown } : {};
  const entries: LogEntryInput[] = [];
  const errors: string[] = [];
  let rejected = 0;
  for (const raw of lines) {
    if (typeof raw === "string") { // a bare string is a message with default metadata
      if (raw.trim()) entries.push(shape({ message: raw }, batchDefaults, opts.defaultHost, now, errors)!); else rejected += 1;
      continue;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { rejected += 1; continue; }
    const e = shape(raw as Record<string, unknown>, batchDefaults, opts.defaultHost, now, errors);
    if (e) entries.push(e); else rejected += 1;
  }
  return { entries, rejected, errors: errors.slice(0, 5) };
}

function shape(raw: Record<string, unknown>, defaults: { service?: unknown; host?: unknown }, defaultHost: string, now: number, errors: string[]): LogEntryInput | null {
  const message = typeof raw.message === "string" ? raw.message : typeof raw.msg === "string" ? raw.msg : "";
  if (!message.trim()) { errors.push("line without a message"); return null; }
  let t = parseTimestamp(raw.timestamp ?? raw.ts ?? raw.time) ?? now;
  if (t < now - LOG_LIMITS.maxAgeMs) { errors.push("line older than 3 days"); return null; }
  if (t > now + LOG_LIMITS.maxFutureMs) t = now;
  const str = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.trim() : fallback);
  const tags: Record<string, string> = {};
  if (raw.tags && typeof raw.tags === "object" && !Array.isArray(raw.tags)) {
    for (const [k, v] of Object.entries(raw.tags as Record<string, unknown>).slice(0, LOG_LIMITS.maxTags)) {
      if (!k || (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean")) continue;
      tags[clip(k, LOG_LIMITS.maxTagKey)] = redactMessage(clip(String(v), LOG_LIMITS.maxTagValue));
    }
  }
  const redacted = redactMessage(clip(message.replace(/\u0000/g, ""), LOG_LIMITS.maxMessage));
  return {
    ts: new Date(t).toISOString(),
    level: normalizeLevel(raw.level ?? raw.severity),
    message: redacted,
    service: clip(str(raw.service, str(defaults.service, "")), LOG_LIMITS.maxService),
    host: clip(str(raw.host, str(defaults.host, defaultHost)), LOG_LIMITS.maxHost),
    tags,
  };
}

// ---- search ----

export type LogQuery = {
  from: string; to: string; levels: LogLevel[]; service: string | null; host: string | null; q: string | null;
  limit: number; cursor: { ts: string; id: string } | null;
};

export function encodeCursor(ts: string, id: string): string { return Buffer.from(`${ts}|${id}`).toString("base64url"); }
export function decodeCursor(value: string): { ts: string; id: string } | null {
  try {
    const [ts, id] = Buffer.from(value, "base64url").toString("utf8").split("|");
    if (!ts || !id || !/^\d+$/.test(id) || !Number.isFinite(Date.parse(ts))) return null;
    return { ts, id };
  } catch { return null; }
}

/** Parses and validates search query-string parameters. Never throws. */
export function parseLogQuery(params: URLSearchParams, now = Date.now()): { ok: true; value: LogQuery } | { ok: false; error: string } {
  const toMs = params.get("to") ? parseTimestamp(params.get("to")) : now;
  const fromMs = params.get("from") ? parseTimestamp(params.get("from")) : (toMs ?? now) - 3600_000;
  if (toMs === null || fromMs === null) return { ok: false, error: "from/to must be ISO timestamps or epoch values." };
  if (fromMs >= toMs) return { ok: false, error: "from must be before to." };
  if (toMs - fromMs > LOG_LIMITS.maxSearchRangeMs) return { ok: false, error: "Time range is limited to 31 days." };
  const levels: LogLevel[] = [];
  for (const l of (params.get("level") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (!(LOG_LEVELS as readonly string[]).includes(l)) return { ok: false, error: `Unknown level: ${l.slice(0, 20)}.` };
    if (!levels.includes(l as LogLevel)) levels.push(l as LogLevel);
  }
  const limitRaw = Number(params.get("limit") ?? LOG_LIMITS.defaultPageSize);
  if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > LOG_LIMITS.maxPageSize) return { ok: false, error: `limit must be 1-${LOG_LIMITS.maxPageSize}.` };
  const cursorRaw = params.get("cursor");
  const cursor = cursorRaw ? decodeCursor(cursorRaw) : null;
  if (cursorRaw && !cursor) return { ok: false, error: "Invalid cursor." };
  const q = (params.get("q") ?? "").trim();
  const text = (name: string, max: number) => { const v = (params.get(name) ?? "").trim(); return v ? v.slice(0, max) : null; };
  return { ok: true, value: { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), levels, service: text("service", LOG_LIMITS.maxService), host: text("host", LOG_LIMITS.maxHost), q: q ? q.slice(0, 300) : null, limit: limitRaw, cursor } };
}

/** WHERE clause for a search (cursor excluded). Parameter numbering starts after `values`. */
export function buildLogWhere(q: Pick<LogQuery, "from" | "to" | "levels" | "service" | "host" | "q">): { where: string; values: unknown[] } {
  const values: unknown[] = [q.from, q.to];
  const conds = ["ts >= $1::timestamptz", "ts <= $2::timestamptz"];
  const add = (sql: (n: number) => string, v: unknown) => { values.push(v); conds.push(sql(values.length)); };
  if (q.levels.length) add((n) => `level = ANY($${n}::text[])`, q.levels);
  if (q.service) add((n) => `service = $${n}`, q.service);
  if (q.host) add((n) => `host = $${n}`, q.host);
  if (q.q) add((n) => `to_tsvector('simple', message) @@ websearch_to_tsquery('simple', $${n})`, q.q); // matches log_entries_fts_idx
  return { where: conds.join(" AND "), values };
}

/** Bucket width (seconds) giving roughly 40-80 bars for the range. */
export function histogramBucketSeconds(fromIso: string, toIso: string): number {
  const span = (Date.parse(toIso) - Date.parse(fromIso)) / 1000;
  const steps = [10, 30, 60, 300, 900, 1800, 3600, 10800, 21600, 43200, 86400];
  return steps.find((s) => span / s <= 80) ?? 86400;
}

// ---- log-based alert hook ----

export type LogRuleSpec = Pick<LogQuery, "levels" | "service" | "host" | "q">;
export type LogRule = { search: LogRuleSpec; windowMinutes: number; comparator: "gt" | "gte"; threshold: number };

/** Pure: does an observed match count breach the rule? (The alert-rules engine calls countLogMatches, then this.) */
export function evaluateLogRule(rule: Pick<LogRule, "comparator" | "threshold">, count: number): boolean {
  return rule.comparator === "gte" ? count >= rule.threshold : count > rule.threshold;
}

/** Pure: SQL + params that count entries matching a saved search in the trailing window ending at `now`. */
export function buildLogCountSql(rule: Pick<LogRule, "search" | "windowMinutes">, now = Date.now()): { sql: string; values: unknown[] } {
  const to = new Date(now).toISOString();
  const from = new Date(now - rule.windowMinutes * 60_000).toISOString();
  const { where, values } = buildLogWhere({ ...rule.search, from, to });
  return { sql: `SELECT count(*)::int AS n FROM log_entries WHERE ${where}`, values };
}
