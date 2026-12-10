// Pure logic for custom dashboards: the versioned JSON schema, strict validation, template-variable
// substitution, time ranges, threshold colours. No server-only imports: unit-tested and client-safe.

export const DASHBOARD_SCHEMA_VERSION = 1;
export const MAX_DEFINITION_BYTES = 64_000;
export const MAX_WIDGETS = 40;
export const MAX_VARS = 4;
export const MAX_SERIES_PER_WIDGET = 6;
export const MAX_DASHBOARDS_PER_USER = 50;
export const GRID_COLUMNS = 4;

export const RANGE_KEYS = ["1h", "6h", "24h", "7d"] as const;
export type RangeKey = (typeof RANGE_KEYS)[number];
export const RANGE_MS: Record<RangeKey, number> = { "1h": 3600_000, "6h": 6 * 3600_000, "24h": 86400_000, "7d": 7 * 86400_000 };
export const RANGE_STEP_SEC: Record<RangeKey, number> = { "1h": 60, "6h": 300, "24h": 900, "7d": 3600 };
export const REFRESH_CHOICES = [0, 15, 30, 60, 300] as const; // seconds; 0 = off

export type VarKind = "server" | "tag" | "check";
export type DashboardVar = { name: string; kind: VarKind };
export type ServerMetric = "cpu" | "mem" | "disk";
export type CustomAgg = "avg" | "min" | "max" | "sum" | "p95";
export type NumberAgg = "last" | "avg" | "max";

export type SeriesSpec =
  | { source: "server"; metric: ServerMetric; server: string; label?: string }
  | { source: "check_latency"; check: string; label?: string }
  | { source: "custom"; name: string; tags: Record<string, string>; agg: CustomAgg; label?: string };

export type NumberSource =
  | { source: "server"; metric: ServerMetric; server: string; agg: NumberAgg }
  | { source: "check_latency"; check: string; agg: NumberAgg }
  | { source: "custom"; name: string; tags: Record<string, string>; agg: CustomAgg }
  | { source: "open_incidents" }
  | { source: "failing_checks" };

export type Thresholds = { warn: number; crit: number; direction: "above" | "below" };

export type WidgetConfig =
  | { type: "timeseries"; series: SeriesSpec[] }
  | { type: "number"; value: NumberSource; unit: string; decimals: number; thresholds: Thresholds | null }
  | { type: "statuslist"; kind: "servers" | "checks" | "websites"; tag: string; limit: number }
  | { type: "incidents"; status: "open" | "all"; limit: number }
  | { type: "markdown"; text: string };

export type Widget = { id: string; title: string; w: number; h: number; config: WidgetConfig };
export type DashboardDefinition = { version: 1; vars: DashboardVar[]; defaults: { range: RangeKey; refreshSec: number }; widgets: Widget[] };

export const WIDGET_TYPES = ["timeseries", "number", "statuslist", "incidents", "markdown"] as const;
export const WIDGET_LABELS: Record<(typeof WIDGET_TYPES)[number], string> = {
  timeseries: "Line chart", number: "Single number", statuslist: "Status list", incidents: "Incidents table", markdown: "Note",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VAR_NAME_RE = /^[a-z][a-z0-9_]{0,15}$/;
const WIDGET_ID_RE = /^[a-z0-9_-]{1,24}$/;
const METRIC_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_.:-]{0,127}$/;
const TAG_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;
const AGGS: readonly string[] = ["avg", "min", "max", "sum", "p95"];

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export const isVarRef = (value: string) => /^\$[a-z][a-z0-9_]{0,15}$/.test(value);

export function validateName(raw: unknown): Result<string> {
  if (typeof raw !== "string") return bad("Name is required.");
  const v = raw.trim();
  if (!v || v.length > 100) return bad("Name must be 1 to 100 characters.");
  return { ok: true, value: v };
}
export function validateDescription(raw: unknown): Result<string> {
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string" || raw.length > 500) return bad("Description must be at most 500 characters.");
  return { ok: true, value: raw.trim() };
}

/** A reference is a literal id (UUID) or a $variable declared in `vars` of the matching kind. */
function refOk(value: unknown, kind: VarKind, vars: DashboardVar[], what: string): Result<string> {
  if (typeof value !== "string") return bad(`${what} is required.`);
  if (isVarRef(value)) {
    const v = vars.find((x) => x.name === value.slice(1));
    return v && v.kind === kind ? { ok: true, value } : bad(`${what}: ${value} is not a declared ${kind} variable.`);
  }
  return UUID_RE.test(value) ? { ok: true, value } : bad(`${what} must be an id or a $variable.`);
}

function tagsOk(raw: unknown, where: string): Result<Record<string, string>> {
  if (raw === undefined || raw === null) return { ok: true, value: {} };
  if (!isObj(raw)) return bad(`${where}: tags must be an object.`);
  const entries = Object.entries(raw);
  if (entries.length > 10) return bad(`${where}: at most 10 tags.`);
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (!TAG_KEY_RE.test(k) || typeof v !== "string" || v.length > 64) return bad(`${where}: invalid tag "${k.slice(0, 30)}".`);
    out[k] = v;
  }
  return { ok: true, value: out };
}

function labelOk(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 60) : undefined;
}

function intIn(raw: unknown, min: number, max: number, fallback: number): number {
  return typeof raw === "number" && Number.isInteger(raw) ? Math.min(max, Math.max(min, raw)) : fallback;
}

function validateSeries(raw: unknown, vars: DashboardVar[], where: string): Result<SeriesSpec> {
  if (!isObj(raw)) return bad(`${where}: must be an object.`);
  const label = labelOk(raw.label);
  if (raw.source === "server") {
    if (raw.metric !== "cpu" && raw.metric !== "mem" && raw.metric !== "disk") return bad(`${where}: metric must be cpu, mem or disk.`);
    const server = refOk(raw.server, "server", vars, `${where} server`);
    return server.ok ? { ok: true, value: { source: "server", metric: raw.metric, server: server.value, ...(label ? { label } : {}) } } : server;
  }
  if (raw.source === "check_latency") {
    const check = refOk(raw.check, "check", vars, `${where} check`);
    return check.ok ? { ok: true, value: { source: "check_latency", check: check.value, ...(label ? { label } : {}) } } : check;
  }
  if (raw.source === "custom") {
    if (typeof raw.name !== "string" || !METRIC_NAME_RE.test(raw.name)) return bad(`${where}: invalid metric name.`);
    const agg = raw.agg === undefined ? "avg" : raw.agg;
    if (typeof agg !== "string" || !AGGS.includes(agg)) return bad(`${where}: agg must be one of ${AGGS.join(", ")}.`);
    const tags = tagsOk(raw.tags, where);
    if (!tags.ok) return tags;
    return { ok: true, value: { source: "custom", name: raw.name, tags: tags.value, agg: agg as CustomAgg, ...(label ? { label } : {}) } };
  }
  return bad(`${where}: unknown source.`);
}

function validateNumberSource(raw: unknown, vars: DashboardVar[]): Result<NumberSource> {
  if (!isObj(raw)) return bad("value must be an object.");
  const lastAgg = raw.agg === undefined ? "last" : raw.agg;
  if (raw.source === "open_incidents") return { ok: true, value: { source: "open_incidents" } };
  if (raw.source === "failing_checks") return { ok: true, value: { source: "failing_checks" } };
  if (raw.source === "server" || raw.source === "check_latency") {
    if (lastAgg !== "last" && lastAgg !== "avg" && lastAgg !== "max") return bad("agg must be last, avg or max.");
    if (raw.source === "server") {
      if (raw.metric !== "cpu" && raw.metric !== "mem" && raw.metric !== "disk") return bad("metric must be cpu, mem or disk.");
      const server = refOk(raw.server, "server", vars, "server");
      return server.ok ? { ok: true, value: { source: "server", metric: raw.metric, server: server.value, agg: lastAgg } } : server;
    }
    const check = refOk(raw.check, "check", vars, "check");
    return check.ok ? { ok: true, value: { source: "check_latency", check: check.value, agg: lastAgg } } : check;
  }
  if (raw.source === "custom") {
    const s = validateSeries(raw, vars, "value");
    if (!s.ok) return s;
    const c = s.value as Extract<SeriesSpec, { source: "custom" }>;
    return { ok: true, value: { source: "custom", name: c.name, tags: c.tags, agg: c.agg } };
  }
  return bad("Unknown number source.");
}

function validateConfig(type: unknown, raw: unknown, vars: DashboardVar[], where: string): Result<WidgetConfig> {
  const cfg = isObj(raw) ? raw : {};
  switch (type) {
    case "timeseries": {
      if (!Array.isArray(cfg.series) || cfg.series.length === 0) return bad(`${where}: add at least one series.`);
      if (cfg.series.length > MAX_SERIES_PER_WIDGET) return bad(`${where}: at most ${MAX_SERIES_PER_WIDGET} series.`);
      const series: SeriesSpec[] = [];
      for (let i = 0; i < cfg.series.length; i++) {
        const s = validateSeries(cfg.series[i], vars, `${where} series ${i + 1}`);
        if (!s.ok) return s;
        series.push(s.value);
      }
      return { ok: true, value: { type: "timeseries", series } };
    }
    case "number": {
      const value = validateNumberSource(cfg.value, vars);
      if (!value.ok) return bad(`${where}: ${value.error}`);
      let thresholds: Thresholds | null = null;
      if (cfg.thresholds !== undefined && cfg.thresholds !== null) {
        const t = cfg.thresholds;
        if (!isObj(t) || typeof t.warn !== "number" || typeof t.crit !== "number" || !Number.isFinite(t.warn) || !Number.isFinite(t.crit)) return bad(`${where}: thresholds need numeric warn and crit.`);
        const direction = t.direction === "below" ? "below" : "above";
        if (direction === "above" && t.warn > t.crit) return bad(`${where}: warn must not exceed crit.`);
        if (direction === "below" && t.warn < t.crit) return bad(`${where}: warn must not be below crit when direction is below.`);
        thresholds = { warn: t.warn, crit: t.crit, direction };
      }
      const unit = typeof cfg.unit === "string" ? cfg.unit.slice(0, 8) : "";
      return { ok: true, value: { type: "number", value: value.value, unit, decimals: intIn(cfg.decimals, 0, 4, 1), thresholds } };
    }
    case "statuslist": {
      const kind = cfg.kind === "checks" || cfg.kind === "servers" || cfg.kind === "websites" ? cfg.kind : null;
      if (!kind) return bad(`${where}: kind must be servers, checks or websites.`);
      const tag = typeof cfg.tag === "string" ? cfg.tag.trim() : "";
      if (tag) {
        if (isVarRef(tag)) { if (!vars.some((v) => v.kind === "tag" && v.name === tag.slice(1))) return bad(`${where}: ${tag} is not a declared tag variable.`); }
        else if (tag.length > 64 || !/^[\x20-\x7e]+$/.test(tag)) return bad(`${where}: invalid tag.`);
      }
      return { ok: true, value: { type: "statuslist", kind, tag, limit: intIn(cfg.limit, 1, 50, 20) } };
    }
    case "incidents":
      return { ok: true, value: { type: "incidents", status: cfg.status === "all" ? "all" : "open", limit: intIn(cfg.limit, 1, 25, 10) } };
    case "markdown":
      if (typeof cfg.text !== "string") return bad(`${where}: text is required.`);
      if (cfg.text.length > 4000) return bad(`${where}: note text is limited to 4000 characters.`);
      return { ok: true, value: { type: "markdown", text: cfg.text } };
    default:
      return bad(`${where}: unknown widget type.`);
  }
}

/** Validates and normalises an untrusted definition. Anything unknown is dropped; the result is safe to store. */
export function validateDefinition(raw: unknown): Result<DashboardDefinition> {
  if (!isObj(raw)) return bad("Definition must be an object.");
  if (raw.version !== DASHBOARD_SCHEMA_VERSION) return bad(`Unsupported schema version (expected ${DASHBOARD_SCHEMA_VERSION}).`);
  let size = 0;
  try { size = JSON.stringify(raw).length; } catch { return bad("Definition is not valid JSON."); }
  if (size > MAX_DEFINITION_BYTES) return bad(`Definition is too large (limit ${MAX_DEFINITION_BYTES / 1000} KB).`);

  const varsRaw = raw.vars === undefined ? [] : raw.vars;
  if (!Array.isArray(varsRaw) || varsRaw.length > MAX_VARS) return bad(`At most ${MAX_VARS} variables.`);
  const vars: DashboardVar[] = [];
  for (const v of varsRaw) {
    if (!isObj(v) || typeof v.name !== "string" || !VAR_NAME_RE.test(v.name)) return bad("Variable names are lowercase letters, digits and underscores (max 16).");
    if (v.kind !== "server" && v.kind !== "tag" && v.kind !== "check") return bad(`Variable $${v.name}: kind must be server, tag or check.`);
    if (vars.some((x) => x.name === v.name)) return bad(`Duplicate variable $${v.name}.`);
    vars.push({ name: v.name, kind: v.kind });
  }

  const d = isObj(raw.defaults) ? raw.defaults : {};
  const range = (RANGE_KEYS as readonly unknown[]).includes(d.range) ? (d.range as RangeKey) : "1h";
  const refreshSec = (REFRESH_CHOICES as readonly unknown[]).includes(d.refreshSec) ? (d.refreshSec as number) : 60;

  if (!Array.isArray(raw.widgets)) return bad("widgets must be an array.");
  if (raw.widgets.length > MAX_WIDGETS) return bad(`At most ${MAX_WIDGETS} widgets.`);
  const widgets: Widget[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < raw.widgets.length; i++) {
    const w = raw.widgets[i];
    const where = `Widget ${i + 1}`;
    if (!isObj(w)) return bad(`${where} must be an object.`);
    if (typeof w.id !== "string" || !WIDGET_ID_RE.test(w.id)) return bad(`${where}: invalid id.`);
    if (ids.has(w.id)) return bad(`${where}: duplicate id.`);
    ids.add(w.id);
    const title = typeof w.title === "string" ? w.title.trim().slice(0, 80) : "";
    // Canonical shape carries the type inside config (see Widget); a top-level `type` is accepted as input and normalised away.
    const type = w.type ?? (isObj(w.config) ? w.config.type : undefined);
    const config = validateConfig(type, w.config, vars, where);
    if (!config.ok) return config;
    widgets.push({ id: w.id, title, w: intIn(w.w, 1, GRID_COLUMNS, 2), h: intIn(w.h, 1, 4, 1), config: config.value });
  }
  return { ok: true, value: { version: 1, vars, defaults: { range, refreshSec }, widgets } };
}

/** Validates one widget on its own (used by the data endpoint) against a set of declared variables. */
export function validateWidget(raw: unknown, vars: DashboardVar[]): Result<Widget> {
  const r = validateDefinition({ version: 1, vars, widgets: [raw] });
  return r.ok ? { ok: true, value: r.value.widgets[0] } : r;
}

export function newWidgetId(existing: Widget[], random = Math.random): string {
  for (;;) {
    const id = "w" + Math.floor(random() * 36 ** 6).toString(36).padStart(6, "0");
    if (!existing.some((w) => w.id === id)) return id;
  }
}

export function defaultWidget(type: (typeof WIDGET_TYPES)[number], id: string, vars: DashboardVar[]): Widget {
  const server = vars.find((v) => v.kind === "server");
  const serverRef = server ? `$${server.name}` : "";
  switch (type) {
    case "timeseries": return { id, title: "CPU", w: 2, h: 2, config: { type, series: [{ source: "server", metric: "cpu", server: serverRef }] } };
    case "number": return { id, title: "Open incidents", w: 1, h: 1, config: { type, value: { source: "open_incidents" }, unit: "", decimals: 0, thresholds: { warn: 1, crit: 3, direction: "above" } } };
    case "statuslist": return { id, title: "Servers", w: 2, h: 2, config: { type, kind: "servers", tag: "", limit: 20 } };
    case "incidents": return { id, title: "Open incidents", w: 2, h: 2, config: { type, status: "open", limit: 10 } };
    case "markdown": return { id, title: "", w: 2, h: 1, config: { type, text: "Notes go here. **Bold**, `code`, lists and [links](https://example.com) work." } };
  }
}

/** Replaces "$name" with the selected value; returns null when it references an unset variable. Literals pass through. */
export function resolveRef(value: string, values: Record<string, string>): { value: string } | { unresolved: string } {
  if (!isVarRef(value)) return { value };
  const name = value.slice(1);
  const v = values[name];
  return v ? { value: v } : { unresolved: name };
}

export function parseRange(raw: unknown): RangeKey {
  return (RANGE_KEYS as readonly unknown[]).includes(raw) ? (raw as RangeKey) : "1h";
}

/** Colour band for a single-number widget. */
export function thresholdTone(value: number | null, t: Thresholds | null): "good" | "warning" | "critical" | "unknown" {
  if (value === null || !Number.isFinite(value)) return "unknown";
  if (!t) return "good";
  if (t.direction === "above") return value >= t.crit ? "critical" : value >= t.warn ? "warning" : "good";
  return value <= t.crit ? "critical" : value <= t.warn ? "warning" : "good";
}

export function formatNumber(value: number | null, decimals: number, unit: string): string {
  if (value === null || !Number.isFinite(value)) return "No data";
  return `${value.toFixed(decimals)}${unit ? (unit.length <= 1 ? unit : ` ${unit}`) : ""}`;
}

/** Moves a widget one place up (-1) or down (+1) in the list; returns the same array when it cannot move. */
export function moveWidget(widgets: Widget[], id: string, delta: -1 | 1): Widget[] {
  const i = widgets.findIndex((w) => w.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= widgets.length) return widgets;
  const next = widgets.slice();
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function resizeWidget(widgets: Widget[], id: string, patch: { w?: number; h?: number }): Widget[] {
  return widgets.map((x) => x.id === id ? { ...x, w: intIn(patch.w ?? x.w, 1, GRID_COLUMNS, x.w), h: intIn(patch.h ?? x.h, 1, 4, x.h) } : x);
}

export type MdBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "paragraph"; text: string };
export type MdInline = { kind: "text" | "bold" | "code"; text: string } | { kind: "link"; text: string; href: string };

/** Tiny markdown subset: headings, bullet lists, paragraphs. Rendered as React nodes (never as HTML). */
export function parseMarkdown(text: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "paragraph", text: para.join(" ") });
    if (list.length) blocks.push({ kind: "list", items: list });
    para = []; list = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (h) { flush(); blocks.push({ kind: "heading", level: h[1].length as 1 | 2 | 3, text: h[2] }); }
    else if (li) { if (para.length) flush(); list.push(li[1]); }
    else if (!line.trim()) flush();
    else { if (list.length) flush(); para.push(line.trim()); }
  }
  flush();
  return blocks;
}

export function parseInline(text: string): MdInline[] {
  const out: MdInline[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ kind: "bold", text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: "code", text: m[2] });
    else out.push({ kind: "link", text: m[3], href: m[4] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}
