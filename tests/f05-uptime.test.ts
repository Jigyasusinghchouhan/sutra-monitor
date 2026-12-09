import { describe, expect, it } from "vitest";
import { clampHours, emptySeries, formatUptimePct, hourRangeLabel, overallUptime, uptimeTone } from "../src/lib/features/f05-uptime";

describe("F05 uptime strip helpers", () => {
  it("clamps ?hours= to 1–168 and defaults to 24", () => {
    expect(clampHours(null)).toBe(24); expect(clampHours(undefined)).toBe(24); expect(clampHours("")).toBe(24); expect(clampHours("  ")).toBe(24);
    expect(clampHours("abc")).toBe(24); expect(clampHours("Infinity")).toBe(24);
    expect(clampHours("0")).toBe(1); expect(clampHours("-5")).toBe(1);
    expect(clampHours("1")).toBe(1); expect(clampHours("24")).toBe(24); expect(clampHours("168")).toBe(168);
    expect(clampHours("169")).toBe(168); expect(clampHours("100000")).toBe(168);
    expect(clampHours("12.4")).toBe(12); expect(clampHours("12.6")).toBe(13);
  });

  it("classifies segments: green ≥99, amber 90–<99, red <90, grey without data", () => {
    expect(uptimeTone(100)).toBe("good"); expect(uptimeTone(99)).toBe("good");
    expect(uptimeTone(98.99)).toBe("warning"); expect(uptimeTone(90)).toBe("warning");
    expect(uptimeTone(89.99)).toBe("critical"); expect(uptimeTone(0)).toBe("critical");
    expect(uptimeTone(null)).toBe("unknown"); expect(uptimeTone(undefined)).toBe("unknown"); expect(uptimeTone(Number.NaN)).toBe("unknown");
  });

  it("overall % is a sample-weighted average over hours with data", () => {
    const h = (i: number) => new Date(Date.UTC(2026, 0, 1, i)).toISOString();
    // 90 results at 100 % + 10 results at 0 % → 90 %, not the unweighted 50 %.
    expect(overallUptime([{ hour: h(0), okPct: 100, samples: 90 }, { hour: h(1), okPct: 0, samples: 10 }, { hour: h(2), okPct: null, samples: 0 }])).toBeCloseTo(90, 6);
    // Without sample counts every hour with data weighs the same; null hours are ignored.
    expect(overallUptime([{ hour: h(0), okPct: 100 }, { hour: h(1), okPct: 50 }, { hour: h(2), okPct: null }])).toBeCloseTo(75, 6);
    expect(overallUptime([{ hour: h(0), okPct: null }, { hour: h(1), okPct: null }])).toBeNull();
    expect(overallUptime([])).toBeNull(); expect(overallUptime(null)).toBeNull(); expect(overallUptime(undefined)).toBeNull();
  });

  it("formats the % label without ever rounding up to 100", () => {
    expect(formatUptimePct(100)).toBe("100%"); expect(formatUptimePct(99.96)).toBe("99.9%"); expect(formatUptimePct(97.25)).toBe("97.2%");
    expect(formatUptimePct(0)).toBe("0%"); expect(formatUptimePct(0.04)).toBe("0.0%"); expect(formatUptimePct(null)).toBe("–");
  });

  it("labels an hour bucket as a one-hour local range", () => {
    expect(hourRangeLabel("2026-01-01T10:00:00.000Z", "en-GB")).toMatch(/^\d{2}:\d{2}–\d{2}:\d{2}$/);
    expect(hourRangeLabel("not a date")).toBe("–");
  });

  it("empty series: N null hours, oldest first, ending at the current hour", () => {
    const now = new Date("2026-03-04T10:37:12.000Z");
    const s = emptySeries(24, now);
    expect(s).toHaveLength(24);
    expect(s.every((p) => p.okPct === null)).toBe(true);
    expect(new Date(s[23].hour).getTime() - new Date(s[0].hour).getTime()).toBe(23 * 3_600_000);
    expect(new Date(s[23].hour).getTime()).toBeLessThanOrEqual(now.getTime());
    expect(now.getTime() - new Date(s[23].hour).getTime()).toBeLessThan(3_600_000);
  });
});
