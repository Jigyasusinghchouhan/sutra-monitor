import { describe, expect, it } from "vitest";
import { clipIntervals, computeUptime, formatSlaPct, groupUptime, mergeIntervals, resolveRange, subtractIntervals } from "../apps/worker/src/sla-math";
import { nextRunAfter, parseRecipients } from "../apps/worker/src/sla-schedule";
import { reportToCsv, type SlaReport } from "../apps/worker/src/sla-report";
import { signReportToken, verifyReportToken } from "../src/lib/report-token";

const H = 3_600_000;
const R = { rangeStart: 0, rangeEnd: 100 * H };

describe("interval helpers", () => {
  it("merges overlapping, touching and nested intervals, drops invalid", () => {
    expect(mergeIntervals([{ start: 5, end: 10 }, { start: 0, end: 6 }, { start: 10, end: 12 }, { start: 1, end: 2 }, { start: 20, end: 20 }, { start: 9, end: 3 }])).toEqual([{ start: 0, end: 12 }]);
  });
  it("clips to a window", () => { expect(clipIntervals([{ start: -5, end: 5 }, { start: 8, end: 20 }, { start: 30, end: 40 }], 0, 10)).toEqual([{ start: 0, end: 5 }, { start: 8, end: 10 }]); });
  it("subtracts: middle split, full cover, edges", () => {
    expect(subtractIntervals([{ start: 0, end: 10 }], [{ start: 3, end: 5 }])).toEqual([{ start: 0, end: 3 }, { start: 5, end: 10 }]);
    expect(subtractIntervals([{ start: 0, end: 10 }], [{ start: -1, end: 11 }])).toEqual([]);
    expect(subtractIntervals([{ start: 0, end: 10 }], [{ start: 0, end: 4 }, { start: 8, end: 10 }])).toEqual([{ start: 4, end: 8 }]);
  });
});

describe("computeUptime", () => {
  it("no outages is 100 %", () => { expect(computeUptime({ ...R, outages: [], maintenance: [] }).uptimePct).toBe(100); });
  it("one 1h outage in 100h is 99 %", () => {
    const r = computeUptime({ ...R, outages: [{ start: 10 * H, end: 11 * H }], maintenance: [] });
    expect(r.uptimePct).toBeCloseTo(99, 10); expect(r.downMs).toBe(H); expect(r.outages).toHaveLength(1);
    expect(r.mttrMs).toBe(H); expect(r.mtbfMs).toBe(99 * H);
  });
  it("overlapping and duplicate incidents count once", () => {
    const r = computeUptime({ ...R, outages: [{ start: 10 * H, end: 12 * H }, { start: 11 * H, end: 13 * H }, { start: 10 * H, end: 12 * H }], maintenance: [] });
    expect(r.downMs).toBe(3 * H); expect(r.outages).toHaveLength(1);
  });
  it("maintenance fully covering an outage removes it and the denominator shrinks", () => {
    const r = computeUptime({ ...R, outages: [{ start: 10 * H, end: 12 * H }], maintenance: [{ start: 9 * H, end: 13 * H }] });
    expect(r.downMs).toBe(0); expect(r.uptimePct).toBe(100); expect(r.excludedMs).toBe(4 * H); expect(r.measuredMs).toBe(96 * H); expect(r.outages).toEqual([]);
  });
  it("partial maintenance overlap only excludes the overlapped part", () => {
    const r = computeUptime({ ...R, outages: [{ start: 10 * H, end: 14 * H }], maintenance: [{ start: 12 * H, end: 20 * H }] });
    expect(r.downMs).toBe(2 * H); expect(r.measuredMs).toBe(92 * H);
    expect(r.uptimePct).toBeCloseTo((90 / 92) * 100, 10);
  });
  it("maintenance inside an outage splits it into two", () => {
    const r = computeUptime({ ...R, outages: [{ start: 10 * H, end: 20 * H }], maintenance: [{ start: 14 * H, end: 16 * H }] });
    expect(r.outages).toHaveLength(2); expect(r.downMs).toBe(8 * H);
  });
  it("overlapping maintenance windows are not double-subtracted", () => {
    const r = computeUptime({ ...R, outages: [], maintenance: [{ start: 10 * H, end: 20 * H }, { start: 15 * H, end: 25 * H }] });
    expect(r.excludedMs).toBe(15 * H);
  });
  it("outage clipped at the range edges, open outage runs to range end", () => {
    const r = computeUptime({ ...R, outages: [{ start: -10 * H, end: 5 * H }, { start: 95 * H, end: null }], maintenance: [] });
    expect(r.downMs).toBe(10 * H); expect(r.outages[1].ongoing).toBe(true); expect(r.outages[0].ongoing).toBe(false);
    expect(r.mttrMs).toBe(5 * H);
  });
  it("boundaries are half-open: an outage ending exactly at range start or starting at range end counts nothing", () => {
    expect(computeUptime({ ...R, outages: [{ start: -5 * H, end: 0 }, { start: 100 * H, end: 105 * H }], maintenance: [] }).downMs).toBe(0);
  });
  it("a check created mid-range is measured only from its creation", () => {
    const r = computeUptime({ ...R, activeFrom: 50 * H, outages: [{ start: 40 * H, end: 60 * H }], maintenance: [] });
    expect(r.periodMs).toBe(50 * H); expect(r.downMs).toBe(10 * H); expect(r.uptimePct).toBeCloseTo(80, 10);
  });
  it("nothing measured (created after range, empty range, all maintenance) is null, never 100", () => {
    expect(computeUptime({ ...R, activeFrom: 200 * H, outages: [], maintenance: [] }).uptimePct).toBeNull();
    expect(computeUptime({ rangeStart: 5, rangeEnd: 5, outages: [], maintenance: [] }).uptimePct).toBeNull();
    expect(computeUptime({ ...R, outages: [{ start: 0, end: null }], maintenance: [{ start: 0, end: null }] }).uptimePct).toBeNull();
  });
  it("whole range down is 0 %", () => { expect(computeUptime({ ...R, outages: [{ start: -1, end: null }], maintenance: [] }).uptimePct).toBe(0); });
  it("open maintenance window (no end) runs to range end", () => {
    expect(computeUptime({ ...R, outages: [], maintenance: [{ start: 90 * H, end: null }] }).excludedMs).toBe(10 * H);
  });
  it("ignores NaN intervals", () => { expect(computeUptime({ ...R, outages: [{ start: NaN, end: 5 }], maintenance: [] }).uptimePct).toBe(100); });
});

describe("groupUptime / formatting", () => {
  const m = (uptimePct: number | null, downMs = 0, n = 0) => ({ uptimePct, downMs, outages: Array.from({ length: n }, () => ({ start: 0, end: 1, ongoing: false })) });
  it("averages members with data, sums downtime", () => {
    expect(groupUptime([m(100), m(98, 5, 2), m(null)])).toEqual({ uptimePct: 99, downMs: 5, outageCount: 2 });
    expect(groupUptime([m(null)]).uptimePct).toBeNull();
  });
  it("never rounds up to 100", () => {
    expect(formatSlaPct(99.9996)).toBe("99.999%"); expect(formatSlaPct(100)).toBe("100%"); expect(formatSlaPct(99.5)).toBe("99.5%");
    expect(formatSlaPct(null)).toBe("n/a"); expect(formatSlaPct(0)).toBe("0%");
  });
});

describe("resolveRange", () => {
  const now = new Date("2026-12-10T15:00:00Z");
  it("previous month and quarter", () => {
    expect(resolveRange("month", now)).toEqual({ start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-12-01T00:00:00Z") });
    expect(resolveRange("quarter", now)).toEqual({ start: new Date("2026-07-01T00:00:00Z"), end: new Date("2026-10-01T00:00:00Z") });
    expect(resolveRange("quarter", new Date("2026-02-10T00:00:00Z"))).toEqual({ start: new Date("2025-10-01T00:00:00Z"), end: new Date("2026-01-01T00:00:00Z") });
    expect(resolveRange("month", new Date("2026-01-05T00:00:00Z"))).toEqual({ start: new Date("2025-12-01T00:00:00Z"), end: new Date("2026-01-01T00:00:00Z") });
  });
  it("week is 7 full days ending at midnight", () => {
    expect(resolveRange("week", now)).toEqual({ start: new Date("2026-12-03T00:00:00Z"), end: new Date("2026-12-10T00:00:00Z") });
  });
  it("custom validates and clamps to now", () => {
    expect(resolveRange("custom", now, { from: "2026-12-01T00:00:00Z", to: "2027-01-01T00:00:00Z" })).toEqual({ start: new Date("2026-12-01T00:00:00Z"), end: now });
    expect("error" in resolveRange("custom", now, { from: "2026-12-05T00:00:00Z", to: "2026-12-01T00:00:00Z" })).toBe(true);
    expect("error" in resolveRange("custom", now, { from: "2027-01-01T00:00:00Z", to: "2027-02-01T00:00:00Z" })).toBe(true);
    expect("error" in resolveRange("custom", now, { from: "2024-01-01T00:00:00Z", to: "2026-12-01T00:00:00Z" })).toBe(true);
    expect("error" in resolveRange("custom", now, { from: "nope", to: "x" })).toBe(true);
  });
});

describe("schedules", () => {
  it("weekly: next Monday 07:00 UTC", () => {
    expect(nextRunAfter("weekly", new Date("2026-12-10T15:00:00Z")).toISOString()).toBe("2026-12-14T07:00:00.000Z"); // Thursday
    expect(nextRunAfter("weekly", new Date("2026-12-14T06:00:00Z")).toISOString()).toBe("2026-12-14T07:00:00.000Z"); // Monday early
    expect(nextRunAfter("weekly", new Date("2026-12-14T07:00:00Z")).toISOString()).toBe("2026-12-21T07:00:00.000Z"); // exactly due -> next week
    expect(nextRunAfter("weekly", new Date("2026-12-13T23:00:00Z")).toISOString()).toBe("2026-12-14T07:00:00.000Z"); // Sunday
  });
  it("monthly: 1st at 07:00 UTC", () => {
    expect(nextRunAfter("monthly", new Date("2026-12-10T00:00:00Z")).toISOString()).toBe("2027-01-01T07:00:00.000Z");
    expect(nextRunAfter("monthly", new Date("2026-12-01T06:00:00Z")).toISOString()).toBe("2026-12-01T07:00:00.000Z");
  });
  it("parses and validates recipients", () => {
    expect(parseRecipients("A@x.com, b@x.com;a@x.com")).toEqual({ recipients: ["a@x.com", "b@x.com"] });
    expect("error" in parseRecipients("")).toBe(true);
    expect("error" in parseRecipients("not-an-email")).toBe(true);
    expect("error" in parseRecipients(Array.from({ length: 21 }, (_, i) => `u${i}@x.com`))).toBe(true);
    expect("error" in parseRecipients(5)).toBe(true);
  });
});

describe("share token", () => {
  const secret = "a".repeat(64);
  const share = { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z", exp: 2_000_000 };
  it("round-trips, rejects expiry, tampering, wrong key and junk", () => {
    const t = signReportToken(share, secret);
    expect(verifyReportToken(t, secret, 1_000_000)).toEqual(share);
    expect(verifyReportToken(t, secret, 2_000_000)).toBeNull();
    expect(verifyReportToken(t, "b".repeat(64), 1_000_000)).toBeNull();
    const [p, s] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ ...share, exp: 9e15 })).toString("base64url");
    expect(verifyReportToken(`${forged}.${s}`, secret, 1_000_000)).toBeNull();
    expect(verifyReportToken(`${p}.`, secret, 1)).toBeNull();
    expect(verifyReportToken("junk", secret, 1)).toBeNull();
    expect(verifyReportToken(`${t}.x`, secret, 1)).toBeNull();
  });
});

describe("csv export", () => {
  it("neutralises formula injection and quotes commas", () => {
    const r = { title: "T", from: "a", to: "b", checks: [{ name: "=cmd|x", serverName: "a,b", uptimePct: 99.5, downMs: 1000, excludedMs: 0, outageCount: 1, mttrMs: null, mtbfMs: null }], servers: [], tags: [], outages: [], incidentsBySeverity: { critical: 0, warning: 0, info: 0 }, noisiest: [] } as unknown as SlaReport;
    const csv = reportToCsv(r);
    expect(csv).toContain("check,'=cmd|x,\"a,b\",99.5");
  });
});
