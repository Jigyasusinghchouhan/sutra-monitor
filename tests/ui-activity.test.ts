import { describe, expect, it } from "vitest";
import { dayBucketsBySeverity } from "../src/lib/ui-activity";

const NOW = new Date("2026-10-14T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

describe("dayBucketsBySeverity", () => {
  it("splits same-day incidents into critical / warning / other series, aligned by index", () => {
    const incidents = [
      { createdAt: daysAgo(0), severity: "critical" },
      { createdAt: daysAgo(0), severity: "critical" },
      { createdAt: daysAgo(0), severity: "warning" },
      { createdAt: daysAgo(1), severity: "info" },
    ];
    const r = dayBucketsBySeverity(incidents, 3, NOW);
    // index 0 = oldest day of the window, index (days-1) = today — same convention as dayBuckets().
    expect(r.critical).toEqual([0, 0, 2]);
    expect(r.warning).toEqual([0, 0, 1]);
    expect(r.other).toEqual([0, 1, 0]);
    expect(r.labels).toHaveLength(3);
  });

  it("treats any non-critical/non-warning severity as 'other' (not just 'info')", () => {
    const r = dayBucketsBySeverity([{ createdAt: daysAgo(0), severity: "unknown-value" }], 1, NOW);
    expect(r.other).toEqual([1]);
    expect(r.critical).toEqual([0]);
    expect(r.warning).toEqual([0]);
  });

  it("drops incidents with no createdAt, an unparsable date, or outside the window", () => {
    const r = dayBucketsBySeverity([
      { createdAt: null, severity: "critical" },
      { createdAt: "not-a-date", severity: "critical" },
      { createdAt: daysAgo(30), severity: "critical" },
    ], 7, NOW);
    expect(r.critical.reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("totals match the all-severities count for the same window", () => {
    const incidents = [
      { createdAt: daysAgo(0), severity: "critical" },
      { createdAt: daysAgo(2), severity: "warning" },
      { createdAt: daysAgo(5), severity: "info" },
    ];
    const r = dayBucketsBySeverity(incidents, 14, NOW);
    const total = r.critical.reduce((a, b) => a + b, 0) + r.warning.reduce((a, b) => a + b, 0) + r.other.reduce((a, b) => a + b, 0);
    expect(total).toBe(3);
  });
});
