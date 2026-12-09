// F10 saved views: pure helpers (no React, no DB) shared by the API route, the DataTable menu and tests.
// Parsing is strict (the API rejects malformed state) and normalisation drops "no filter" values
// ("", "all", [], false, empty date range) so two states that filter the same way compare equal.
import type { SavedViewDto, ViewDateRange, ViewFilterValue, ViewFilters, ViewPreset, ViewSort, ViewState } from "./f10-types";

export const MAX_VIEW_STATE_BYTES = 16 * 1024;
export const MAX_VIEW_NAME_LENGTH = 80;
export const MAX_VIEWS_PER_TABLE = 50;
const MAX_SEARCH_LENGTH = 200;
const MAX_FILTER_KEYS = 32;
const MAX_FILTER_STRING = 200;
const MAX_MULTI_VALUES = 50;

const TABLE_KEY_RE = /^[a-z0-9][a-z0-9_:-]{0,63}$/;
const FILTER_KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

export function validateTableKey(input: unknown): Result<string> {
  if (typeof input !== "string" || !TABLE_KEY_RE.test(input)) return bad("Invalid table.");
  return { ok: true, value: input };
}

export function validateViewName(input: unknown): Result<string> {
  if (typeof input !== "string") return bad("Name is required.");
  const name = input.trim();
  if (!name) return bad("Name is required.");
  if (name.length > MAX_VIEW_NAME_LENGTH) return bad(`Name must be at most ${MAX_VIEW_NAME_LENGTH} characters.`);
  if (CONTROL_RE.test(name)) return bad("Name contains invalid characters.");
  return { ok: true, value: name };
}

/** True when the value means "this filter is off". */
export function isEmptyFilterValue(v: ViewFilterValue | undefined | null): boolean {
  if (v === undefined || v === null || v === false) return true;
  if (typeof v === "string") return v === "" || v === "all";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return !(v as ViewDateRange).from && !(v as ViewDateRange).to;
  return false;
}

/** Drops "off" filters and sorts keys so equal filtering serialises identically. */
export function compactFilters(filters: ViewFilters | undefined | null): ViewFilters {
  const out: ViewFilters = {};
  if (!filters) return out;
  for (const key of Object.keys(filters).sort()) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const v = filters[key];
    if (isEmptyFilterValue(v)) continue;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const r: ViewDateRange = {};
      if (v.from) r.from = v.from;
      if (v.to) r.to = v.to;
      out[key] = r;
    } else {
      out[key] = Array.isArray(v) ? [...v] : v;
    }
  }
  return out;
}

function parseFilterValue(v: unknown): Result<ViewFilterValue | undefined> {
  if (v === undefined || v === null) return { ok: true, value: undefined };
  if (typeof v === "boolean") return { ok: true, value: v };
  if (typeof v === "string") return v.length > MAX_FILTER_STRING ? bad("Filter value too long.") : { ok: true, value: v };
  if (Array.isArray(v)) {
    if (v.length > MAX_MULTI_VALUES) return bad("Too many filter values.");
    if (!v.every((x) => typeof x === "string" && x.length <= MAX_FILTER_STRING)) return bad("Invalid filter value.");
    return { ok: true, value: v as string[] };
  }
  if (isPlainObject(v)) {
    const extra = Object.keys(v).filter((k) => k !== "from" && k !== "to");
    if (extra.length) return bad("Invalid date range.");
    const r: ViewDateRange = {};
    for (const k of ["from", "to"] as const) {
      const d = v[k];
      if (d === undefined || d === null || d === "") continue;
      if (typeof d !== "string" || !DATE_RE.test(d)) return bad("Invalid date range.");
      r[k] = d;
    }
    return { ok: true, value: r };
  }
  return bad("Invalid filter value.");
}

function parseSort(v: unknown): Result<ViewSort | undefined> {
  if (v === undefined) return { ok: true, value: undefined };
  if (v === null) return { ok: true, value: null };
  if (!isPlainObject(v)) return bad("Invalid sort.");
  const key = v.key;
  const dir = v.dir === "asc" ? "asc" : v.dir === "desc" ? "desc" : null;
  if (typeof key !== "string" || !FILTER_KEY_RE.test(key) || !dir || Object.keys(v).some((k) => k !== "key" && k !== "dir")) return bad("Invalid sort.");
  return { ok: true, value: { key, dir } };
}

/** Strict parse of untrusted input (API body, stored JSON) into a normalised ViewState. */
export function parseViewState(input: unknown): Result<ViewState> {
  if (!isPlainObject(input)) return bad("Invalid view state.");
  const extra = Object.keys(input).filter((k) => k !== "search" && k !== "filters" && k !== "sort");
  if (extra.length) return bad("Invalid view state.");

  const search = input.search ?? "";
  if (typeof search !== "string") return bad("Invalid search.");
  if (search.length > MAX_SEARCH_LENGTH) return bad("Search is too long.");

  const rawFilters = input.filters ?? {};
  if (!isPlainObject(rawFilters)) return bad("Invalid filters.");
  const keys = Object.keys(rawFilters);
  if (keys.length > MAX_FILTER_KEYS) return bad("Too many filters.");
  const filters: ViewFilters = {};
  for (const key of keys) {
    if (!FILTER_KEY_RE.test(key) || FORBIDDEN_KEYS.has(key)) return bad("Invalid filter key.");
    const parsed = parseFilterValue(rawFilters[key]);
    if (!parsed.ok) return parsed;
    if (parsed.value !== undefined) filters[key] = parsed.value;
  }

  const sort = parseSort(input.sort);
  if (!sort.ok) return sort;

  const state: ViewState = { search, filters: compactFilters(filters) };
  if (sort.value !== undefined) state.sort = sort.value;
  return { ok: true, value: state };
}

/** Canonical JSON (stable key order, "off" filters dropped). Used for storage-size checks and equality. */
export function serializeViewState(state: ViewState): string {
  const out: { search: string; filters: ViewFilters; sort?: ViewSort } = { search: state.search ?? "", filters: compactFilters(state.filters) };
  if (state.sort !== undefined) out.sort = state.sort ? { key: state.sort.key, dir: state.sort.dir } : null;
  return JSON.stringify(out);
}

export function viewStateBytes(state: ViewState): number {
  return new TextEncoder().encode(serializeViewState(state)).length;
}

/** Parse + size limit, as the API applies it. */
export function validateViewState(input: unknown): Result<ViewState> {
  const parsed = parseViewState(input);
  if (!parsed.ok) return parsed;
  if (viewStateBytes(parsed.value) > MAX_VIEW_STATE_BYTES) return bad(`View state is too large (max ${MAX_VIEW_STATE_BYTES / 1024} KB).`);
  return parsed;
}

/** The current table state as a full (sort included) ViewState. */
export type TableViewState = { search: string; filters: ViewFilters; sort: ViewSort };
export type TableViewKeys = { filterKeys?: readonly string[]; sortKeys?: readonly string[] };

/**
 * Turns a stored/preset view into the exact state to apply to a table:
 *  - filters whose key the table no longer has are dropped (a saved view must never break a table);
 *  - `sort` omitted (presets) keeps the current sort; a sort on a column that is no longer sortable is ignored.
 */
export function resolveViewState(view: ViewState, current: TableViewState, keys: TableViewKeys = {}): TableViewState {
  const filters = compactFilters(view.filters);
  if (keys.filterKeys) {
    const known = new Set(keys.filterKeys);
    for (const k of Object.keys(filters)) if (!known.has(k)) delete filters[k];
  }
  let sort: ViewSort = current.sort;
  if (view.sort !== undefined) {
    if (view.sort === null) sort = null;
    else if (!keys.sortKeys || keys.sortKeys.includes(view.sort.key)) sort = { key: view.sort.key, dir: view.sort.dir };
  }
  return { search: view.search ?? "", filters, sort };
}

/** Does the table currently show exactly this view? (A view without `sort` matches any sort.) */
export function viewMatches(view: ViewState, current: TableViewState): boolean {
  const a: ViewState = { search: view.search ?? "", filters: view.filters };
  const b: ViewState = { search: current.search ?? "", filters: current.filters };
  if (view.sort !== undefined) { a.sort = view.sort; b.sort = current.sort; }
  return serializeViewState(a) === serializeViewState(b);
}

/** Short human summary, e.g. `Search "web" · 2 filters · sorted by health ↓`. */
export function describeViewState(state: ViewState): string {
  const parts: string[] = [];
  if (state.search) parts.push(`Search "${state.search}"`);
  const n = Object.keys(compactFilters(state.filters)).length;
  if (n) parts.push(`${n} filter${n === 1 ? "" : "s"}`);
  if (state.sort) parts.push(`sorted by ${state.sort.key} ${state.sort.dir === "asc" ? "↑" : "↓"}`);
  return parts.length ? parts.join(" · ") : "No search or filters";
}

/** Order: default first, then by name (case-insensitive). */
export function sortSavedViews(views: SavedViewDto[]): SavedViewDto[] {
  return [...views].sort((a, b) => (a.isDefault === b.isDefault ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) : a.isDefault ? -1 : 1));
}

/**
 * Built-in presets, keyed by the DataTable `viewsKey`. Filter keys and values mirror the FilterDefs of each page:
 *   servers        → src/app/(dashboard)/servers/page.tsx       (hosting: aws|on_prem, health: HEALTH_STATUS keys)
 *   agents         → src/app/(dashboard)/agents/page.tsx        (status: AGENT_STATUS keys)
 *   notifications  → src/app/(dashboard)/notifications/page.tsx (status: NOTIFICATION_STATUS keys)
 *   server-checks  → src/components/server/ChecksTab.tsx        (status: CHECK_STATUS keys)
 */
export const VIEW_PRESETS: Record<string, ViewPreset[]> = {
  servers: [
    { id: "unhealthy", name: "Unhealthy", state: { search: "", filters: { health: "unhealthy" } } },
    { id: "aws", name: "AWS", state: { search: "", filters: { hosting: "aws" } } },
    { id: "on-prem", name: "On-Prem", state: { search: "", filters: { hosting: "on_prem" } } },
  ],
  agents: [
    { id: "offline", name: "Offline", state: { search: "", filters: { status: "offline" } } },
  ],
  notifications: [
    { id: "failed", name: "Failed", state: { search: "", filters: { status: "failed" } } },
  ],
  "server-checks": [
    { id: "failing", name: "Failing", state: { search: "", filters: { status: "failing" } } },
  ],
};

export function presetsFor(tableKey: string | undefined): ViewPreset[] {
  return (tableKey && VIEW_PRESETS[tableKey]) || [];
}
