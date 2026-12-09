import { describe, expect, it } from "vitest";
import {
  MAX_VIEW_NAME_LENGTH, MAX_VIEW_STATE_BYTES, VIEW_PRESETS, compactFilters, describeViewState, parseViewState, presetsFor, resolveViewState,
  serializeViewState, sortSavedViews, validateTableKey, validateViewName, validateViewState, viewMatches, viewStateBytes,
} from "../src/lib/features/f10-views";
import { toSavableState } from "../src/lib/features/f10-use-saved-views";
import type { SavedViewDto } from "../src/lib/features/f10-types";

describe("F10 view state: serialize", () => {
  it("drops 'off' filters and orders keys, so equal filtering serialises identically", () => {
    const a = serializeViewState({ search: "web", filters: { health: "unhealthy", hosting: "all", tags: [], on: false, date: { from: "", to: "" } }, sort: { key: "name", dir: "asc" } });
    const b = serializeViewState({ search: "web", filters: { date: {}, health: "unhealthy" }, sort: { key: "name", dir: "asc" } });
    expect(a).toBe(b);
    expect(JSON.parse(a)).toEqual({ search: "web", filters: { health: "unhealthy" }, sort: { key: "name", dir: "asc" } });
  });
  it("keeps sort null (explicitly unsorted) but omits an undefined sort (preset = keep current)", () => {
    expect(JSON.parse(serializeViewState({ search: "", filters: {}, sort: null }))).toEqual({ search: "", filters: {}, sort: null });
    expect(JSON.parse(serializeViewState({ search: "", filters: {} }))).toEqual({ search: "", filters: {} });
  });
  it("compactFilters keeps multi, toggle and partial date ranges", () => {
    expect(compactFilters({ kinds: ["a", "b"], failing: true, date: { from: "2026-01-01" } })).toEqual({ date: { from: "2026-01-01" }, failing: true, kinds: ["a", "b"] });
  });
  it("round-trips through parse", () => {
    const state = { search: "x", filters: { status: "failed", date: { from: "2026-01-01", to: "2026-01-31" } }, sort: { key: "sent", dir: "desc" as const } };
    const parsed = parseViewState(JSON.parse(serializeViewState(state)));
    expect(parsed.ok && serializeViewState(parsed.value)).toBe(serializeViewState(state));
  });
});

describe("F10 view state: parse / validate (API input)", () => {
  it("accepts the DataTable shapes", () => {
    const r = parseViewState({ search: "a", filters: { s: "x", m: ["1"], t: true, d: { from: "2026-02-01" } }, sort: { key: "health", dir: "desc" } });
    expect(r.ok).toBe(true);
  });
  it("defaults missing search/filters", () => {
    const r = parseViewState({});
    expect(r).toEqual({ ok: true, value: { search: "", filters: {} } });
  });
  it("rejects malformed input", () => {
    for (const bad of [null, [], "x", 1, { search: 1 }, { filters: [] }, { filters: { k: 3 } }, { filters: { k: [1] } }, { filters: { "bad key!": "x" } },
      { filters: { d: { from: "yesterday" } } }, { filters: { d: { from: "2026-01-01", extra: "1" } } }, { sort: { key: "a", dir: "up" } }, { sort: "a" }, { other: 1 },
      { filters: JSON.parse('{"__proto__": "x"}') }]) {
      expect(parseViewState(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
  it("enforces the 16 KB size limit", () => {
    const filters: Record<string, string[]> = {};
    for (let i = 0; i < 30; i++) filters[`k${i}`] = Array.from({ length: 50 }, (_, j) => `value-${i}-${j}-xxxxxxxx`);
    const state = { search: "", filters };
    expect(parseViewState(state).ok).toBe(true);
    expect(viewStateBytes(state)).toBeGreaterThan(MAX_VIEW_STATE_BYTES);
    const r = validateViewState(state);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/too large/);
    expect(validateViewState({ search: "small", filters: { a: "b" } }).ok).toBe(true);
  });
  it("validates names and table keys", () => {
    expect(validateViewName("  Mine  ")).toEqual({ ok: true, value: "Mine" });
    expect(validateViewName("").ok).toBe(false);
    expect(validateViewName("   ").ok).toBe(false);
    expect(validateViewName(5).ok).toBe(false);
    expect(validateViewName("x".repeat(MAX_VIEW_NAME_LENGTH)).ok).toBe(true);
    expect(validateViewName("x".repeat(MAX_VIEW_NAME_LENGTH + 1)).ok).toBe(false);
    expect(validateViewName("a\u0000b").ok).toBe(false);
    expect(validateTableKey("servers").ok).toBe(true);
    expect(validateTableKey("server-checks").ok).toBe(true);
    for (const bad of [null, "", "Servers", "a b", "x".repeat(65), "-x"]) expect(validateTableKey(bad).ok, String(bad)).toBe(false);
  });
});

describe("F10 view state: apply", () => {
  const current = { search: "old", filters: { health: "healthy" }, sort: { key: "name", dir: "asc" as const } };

  it("a saved view replaces search, filters and sort", () => {
    expect(resolveViewState({ search: "db", filters: { hosting: "aws" }, sort: { key: "cpu", dir: "desc" } }, current))
      .toEqual({ search: "db", filters: { hosting: "aws" }, sort: { key: "cpu", dir: "desc" } });
  });
  it("a preset (no sort) keeps the current sort", () => {
    expect(resolveViewState({ search: "", filters: { health: "unhealthy" } }, current)).toEqual({ search: "", filters: { health: "unhealthy" }, sort: current.sort });
  });
  it("sort null clears sorting", () => {
    expect(resolveViewState({ search: "", filters: {}, sort: null }, current).sort).toBeNull();
  });
  it("drops filters and sorts the table no longer has", () => {
    const r = resolveViewState({ search: "", filters: { hosting: "aws", gone: "x" }, sort: { key: "removedCol", dir: "asc" } }, current, { filterKeys: ["hosting", "health"], sortKeys: ["name", "cpu"] });
    expect(r).toEqual({ search: "", filters: { hosting: "aws" }, sort: current.sort });
  });
  it("viewMatches ignores 'off' filters and, for presets, the sort", () => {
    const table = { search: "", filters: { health: "unhealthy", hosting: "all" }, sort: { key: "cpu", dir: "desc" as const } };
    expect(viewMatches({ search: "", filters: { health: "unhealthy" } }, table)).toBe(true);
    expect(viewMatches({ search: "", filters: { health: "unhealthy" }, sort: { key: "name", dir: "asc" } }, table)).toBe(false);
    expect(viewMatches({ search: "", filters: { health: "unhealthy" }, sort: { key: "cpu", dir: "desc" } }, table)).toBe(true);
  });
  it("toSavableState captures the full table state (sort included, off filters dropped)", () => {
    expect(toSavableState({ search: "x", filters: { a: "all", b: "1" }, sort: null })).toEqual({ search: "x", filters: { b: "1" }, sort: null });
  });
  it("describes a state for humans", () => {
    expect(describeViewState({ search: "", filters: {} })).toBe("No search or filters");
    expect(describeViewState({ search: "web", filters: { a: "1", b: true }, sort: { key: "cpu", dir: "desc" } })).toBe('Search "web" · 2 filters · sorted by cpu ↓');
  });
  it("orders saved views default-first, then by name", () => {
    const v = (name: string, isDefault = false): SavedViewDto => ({ id: name, tableKey: "t", name, state: { search: "", filters: {} }, isDefault, createdAt: "", updatedAt: "" });
    expect(sortSavedViews([v("b"), v("A"), v("z", true)]).map((x) => x.name)).toEqual(["z", "A", "b"]);
  });
});

describe("F10 presets", () => {
  it("match the filter keys/values the tables use", () => {
    expect(presetsFor("servers").map((p) => [p.name, p.state.filters])).toEqual([["Unhealthy", { health: "unhealthy" }], ["AWS", { hosting: "aws" }], ["On-Prem", { hosting: "on_prem" }]]);
    expect(presetsFor("agents").map((p) => [p.name, p.state.filters])).toEqual([["Offline", { status: "offline" }]]);
    expect(presetsFor("notifications").map((p) => [p.name, p.state.filters])).toEqual([["Failed", { status: "failed" }]]);
    expect(presetsFor(undefined)).toEqual([]);
    expect(presetsFor("unknown-table")).toEqual([]);
  });
  it("every preset is a valid, sort-less state", () => {
    for (const list of Object.values(VIEW_PRESETS)) for (const p of list) {
      expect(validateViewState(p.state).ok, p.name).toBe(true);
      expect(p.state.sort).toBeUndefined();
    }
  });
});
