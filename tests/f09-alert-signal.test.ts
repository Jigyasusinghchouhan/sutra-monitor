import { describe, expect, it } from "vitest";
import {
  MAX_SEEN_IDS, TEST_INCIDENT_ID, describeFresh, diffCriticalIncidents, isOpenCritical, parseSeen, type SignalIncident,
} from "../src/lib/features/f09-alert-signal";

const inc = (id: string, severity = "critical", status = "open", extra: Partial<SignalIncident> = {}): SignalIncident =>
  ({ id, title: `Incident ${id}`, status, severity, serverName: null, ...extra });

describe("f09 isOpenCritical", () => {
  it("is true only for open + critical", () => {
    expect(isOpenCritical(inc("a"))).toBe(true);
    expect(isOpenCritical(inc("a", "warning"))).toBe(false);
    expect(isOpenCritical(inc("a", "info"))).toBe(false);
    expect(isOpenCritical(inc("a", "critical", "resolved"))).toBe(false);
    expect(isOpenCritical(inc("a", "critical", "auto_resolved"))).toBe(false);
  });
});

describe("f09 diffCriticalIncidents", () => {
  it("first load (nothing remembered) marks everything seen and alerts nothing", () => {
    const list = [inc("1"), inc("2", "warning"), inc("3", "critical", "resolved")];
    const r = diffCriticalIncidents(list, null);
    expect(r.fresh).toEqual([]);
    expect(new Set(r.seen)).toEqual(new Set(["1", "2", "3"]));
  });

  it("an empty remembered list is not a first load: open critical incidents alert", () => {
    const r = diffCriticalIncidents([inc("1")], []);
    expect(r.fresh.map((i) => i.id)).toEqual(["1"]);
  });

  it("returns only NEW open critical incidents, in API order", () => {
    const seen = ["1", "2"];
    const list = [inc("5"), inc("4", "warning"), inc("3", "critical", "resolved"), inc("2"), inc("1"), inc("6")];
    const r = diffCriticalIncidents(list, seen);
    expect(r.fresh.map((i) => i.id)).toEqual(["5", "6"]);
    expect(new Set(r.seen)).toEqual(new Set(["1", "2", "3", "4", "5", "6"]));
  });

  it("does not re-alert an incident on the next poll", () => {
    const first = diffCriticalIncidents([inc("1")], []);
    expect(first.fresh).toHaveLength(1);
    const second = diffCriticalIncidents([inc("1")], first.seen);
    expect(second.fresh).toEqual([]);
  });

  it("a non-critical incident that is seen and later escalates to critical does not alert (same id)", () => {
    const first = diffCriticalIncidents([inc("1", "warning")], []);
    expect(first.fresh).toEqual([]);
    expect(diffCriticalIncidents([inc("1", "critical")], first.seen).fresh).toEqual([]);
  });

  it("ignores duplicate ids in one response", () => {
    const r = diffCriticalIncidents([inc("9"), inc("9")], []);
    expect(r.fresh.map((i) => i.id)).toEqual(["9"]);
    expect(r.seen).toEqual(["9"]);
  });

  it("keeps remembering ids that dropped out of the list (resolved incidents scrolled off)", () => {
    const r = diffCriticalIncidents([inc("new", "info")], ["old-1", "old-2"]);
    expect(r.seen).toEqual(["old-1", "old-2", "new"]);
    expect(r.fresh).toEqual([]);
  });

  it("caps remembered ids at MAX_SEEN_IDS, keeping every currently listed id and the most recent older ones", () => {
    const older = Array.from({ length: MAX_SEEN_IDS }, (_, i) => `o${i}`);
    const r = diffCriticalIncidents([inc("cur", "warning")], older);
    expect(r.seen).toHaveLength(MAX_SEEN_IDS);
    expect(r.seen).toContain("cur");
    expect(r.seen).toContain(`o${MAX_SEEN_IDS - 1}`);
    expect(r.seen).not.toContain("o0");
  });

  it("preserves the full incident objects in fresh", () => {
    const item = inc("x", "critical", "open", { serverName: "web-1", createdAt: "2026-10-07T10:00:00Z" });
    expect(diffCriticalIncidents([item], []).fresh[0]).toBe(item);
  });
});

describe("f09 parseSeen", () => {
  it("parses a JSON string array", () => { expect(parseSeen('["a","b"]')).toEqual(["a", "b"]); });
  it("drops non-string entries", () => { expect(parseSeen('["a",1,null,"b"]')).toEqual(["a", "b"]); });
  it("treats missing / corrupt / non-array values as nothing remembered (null)", () => {
    expect(parseSeen(null)).toBeNull();
    expect(parseSeen(undefined)).toBeNull();
    expect(parseSeen("")).toBeNull();
    expect(parseSeen("{oops")).toBeNull();
    expect(parseSeen('{"a":1}')).toBeNull();
  });
  it("keeps an empty array as an empty (non-null) list", () => { expect(parseSeen("[]")).toEqual([]); });
});

describe("f09 describeFresh", () => {
  it("links to the first incident and counts the rest", () => {
    const d = describeFresh([inc("a b", "critical", "open", { serverName: "db-1" }), inc("c")]);
    expect(d).toEqual({ title: "Incident a b", detail: "on db-1", href: "/incidents/a%20b", more: 1 });
  });
  it("the test incident links to the incidents list", () => {
    expect(describeFresh([inc(TEST_INCIDENT_ID)])?.href).toBe("/incidents");
  });
  it("returns null for nothing", () => { expect(describeFresh([])).toBeNull(); });
});
