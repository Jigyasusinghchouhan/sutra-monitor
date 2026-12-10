import { describe, expect, it } from "vitest";
import {
  MAX_WIDGETS, defaultWidget, formatNumber, moveWidget, parseInline, parseMarkdown, resizeWidget, resolveRef, thresholdTone, validateDefinition, validateWidget,
  type DashboardDefinition,
} from "../src/lib/dashboards";
import { buildTemplate, TEMPLATE_KEYS } from "../src/lib/dashboard-templates";
import { parseShareToken, signShareToken, verifyShareToken } from "../src/lib/dashboard-token";

const ID = "11111111-1111-4111-8111-111111111111";
const KEY = "a".repeat(64);
const def = (over: Record<string, unknown> = {}) => ({ version: 1, vars: [], widgets: [], ...over });

describe("validateDefinition", () => {
  it("accepts an empty dashboard and applies defaults", () => {
    const r = validateDefinition(def());
    expect(r.ok && r.value.defaults).toEqual({ range: "1h", refreshSec: 60 });
  });
  it("rejects wrong version, non-objects and oversize definitions", () => {
    expect(validateDefinition(def({ version: 2 })).ok).toBe(false);
    expect(validateDefinition("x").ok).toBe(false);
    const r = validateDefinition(def({ widgets: [{ id: "a", type: "markdown", config: { text: "x" }, pad: "y".repeat(70_000) }] }));
    expect(!r.ok && r.error).toMatch(/too large/);
  });
  it("caps the widget count and rejects duplicate ids", () => {
    const many = Array.from({ length: MAX_WIDGETS + 1 }, (_, i) => ({ id: `w${i}`, type: "markdown", config: { text: "" } }));
    expect(validateDefinition(def({ widgets: many })).ok).toBe(false);
    const dup = [{ id: "a", type: "markdown", config: { text: "" } }, { id: "a", type: "markdown", config: { text: "" } }];
    expect(validateDefinition(def({ widgets: dup })).ok).toBe(false);
  });
  it("requires variables used by widgets to be declared with the right kind", () => {
    const w = { id: "a", type: "timeseries", config: { series: [{ source: "server", metric: "cpu", server: "$server" }] } };
    expect(validateDefinition(def({ widgets: [w] })).ok).toBe(false);
    expect(validateDefinition(def({ vars: [{ name: "server", kind: "tag" }], widgets: [w] })).ok).toBe(false);
    expect(validateDefinition(def({ vars: [{ name: "server", kind: "server" }], widgets: [w] })).ok).toBe(true);
  });
  it("rejects non-UUID literal ids and unknown widget types", () => {
    const w = { id: "a", type: "number", config: { value: { source: "server", metric: "cpu", server: "'; DROP TABLE x" } } };
    expect(validateDefinition(def({ widgets: [w] })).ok).toBe(false);
    expect(validateDefinition(def({ widgets: [{ id: "a", type: "iframe", config: {} }] })).ok).toBe(false);
  });
  it("clamps sizes and validates thresholds", () => {
    const w = { id: "a", type: "number", w: 99, h: 0, config: { value: { source: "open_incidents" }, thresholds: { warn: 5, crit: 1, direction: "above" } } };
    expect(validateDefinition(def({ widgets: [w] })).ok).toBe(false);
    const ok = validateDefinition(def({ widgets: [{ ...w, config: { value: { source: "open_incidents" } } }] }));
    expect(ok.ok && [ok.value.widgets[0].w, ok.value.widgets[0].h]).toEqual([4, 1]);
  });
  it("drops unknown keys (normalised output)", () => {
    const r = validateDefinition(def({ evil: 1, widgets: [{ id: "a", type: "markdown", config: { text: "hi", extra: 1 }, junk: true }] }));
    expect(r.ok && JSON.stringify(r.value)).not.toMatch(/evil|junk|extra/);
  });
  it("validates every default widget", () => {
    for (const t of ["timeseries", "number", "statuslist", "incidents", "markdown"] as const) {
      expect(validateWidget(defaultWidget(t, "x", [{ name: "server", kind: "server" }]), [{ name: "server", kind: "server" }]).ok, t).toBe(true);
    }
  });
});

describe("templates", () => {
  const data = { servers: [{ id: ID, name: "web-1" }], websites: [{ id: "22222222-2222-4222-8222-222222222222", name: "Site" }] };
  it("every template validates against the schema", () => {
    for (const k of TEMPLATE_KEYS) { const r = validateDefinition(buildTemplate(k, data)); expect(r.ok, `${k}: ${!r.ok && r.error}`).toBe(true); }
  });
  it("builds only from the real data it is given and omits empty charts", () => {
    const empty = buildTemplate("fleet", { servers: [], websites: [] }) as DashboardDefinition;
    expect(empty.widgets.some((w) => w.config.type === "timeseries")).toBe(false);
    const full = buildTemplate("fleet", data) as DashboardDefinition;
    expect(JSON.stringify(full)).toContain(ID);
  });
});

describe("helpers", () => {
  it("resolves variables", () => {
    expect(resolveRef("$server", { server: ID })).toEqual({ value: ID });
    expect(resolveRef("$server", {})).toEqual({ unresolved: "server" });
    expect(resolveRef(ID, {})).toEqual({ value: ID });
  });
  it("thresholds above and below", () => {
    const up = { warn: 80, crit: 90, direction: "above" as const };
    expect([thresholdTone(10, up), thresholdTone(85, up), thresholdTone(95, up), thresholdTone(null, up)]).toEqual(["good", "warning", "critical", "unknown"]);
    const down = { warn: 20, crit: 10, direction: "below" as const };
    expect([thresholdTone(50, down), thresholdTone(15, down), thresholdTone(5, down)]).toEqual(["good", "warning", "critical"]);
  });
  it("formats numbers", () => {
    expect(formatNumber(12.345, 1, "%")).toBe("12.3%");
    expect(formatNumber(120, 0, "ms")).toBe("120 ms");
    expect(formatNumber(null, 0, "")).toBe("No data");
  });
  it("moves and resizes widgets", () => {
    const ws = ["a", "b", "c"].map((id) => defaultWidget("markdown", id, []));
    expect(moveWidget(ws, "b", -1).map((w) => w.id)).toEqual(["b", "a", "c"]);
    expect(moveWidget(ws, "a", -1)).toBe(ws);
    expect(resizeWidget(ws, "a", { w: 9 })[0].w).toBe(4);
  });
  it("parses markdown without producing HTML and only http(s) links", () => {
    expect(parseMarkdown("# T\n- a\n- b\n\ntext")).toEqual([{ kind: "heading", level: 1, text: "T" }, { kind: "list", items: ["a", "b"] }, { kind: "paragraph", text: "text" }]);
    const inl = parseInline("x [ok](https://a.io) [bad](javascript:alert(1)) **b**");
    expect(inl.filter((n) => n.kind === "link")).toHaveLength(1);
  });
});

describe("share tokens", () => {
  it("verifies a token against its nonce and rejects rotation, tampering and bad keys", () => {
    const t = signShareToken(ID, "n1", KEY);
    expect(parseShareToken(t)?.id).toBe(ID);
    expect(verifyShareToken(t, "n1", KEY)).toBe(true);
    expect(verifyShareToken(t, "n2", KEY)).toBe(false);
    expect(verifyShareToken(t, null, KEY)).toBe(false);
    expect(verifyShareToken(t, "n1", "b".repeat(64))).toBe(false);
    expect(verifyShareToken(t.slice(0, -1) + (t.endsWith("A") ? "B" : "A"), "n1", KEY)).toBe(false);
    expect(parseShareToken("garbage")).toBeNull();
  });
});
