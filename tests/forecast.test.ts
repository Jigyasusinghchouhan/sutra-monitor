import { describe, expect, it } from "vitest";
import { forecastLabel, hoursUntilFull } from "../src/lib/forecast";

describe("hoursUntilFull", () => {
  it("projects a steadily rising series", () => {
    // +1 %/step from 50 → 100 needs ~40 more steps after 60, stepHours 2
    const v = Array.from({ length: 11 }, (_, i) => 50 + i);
    expect(hoursUntilFull(v, 2)).toBeCloseTo(80, 5);
  });
  it("returns null for flat, falling or too-short series", () => {
    expect(hoursUntilFull([40, 40, 40, 40, 40], 1)).toBeNull();
    expect(hoursUntilFull([60, 55, 50, 45, 40], 1)).toBeNull();
    expect(hoursUntilFull([1, 2, 3], 1)).toBeNull();
  });
  it("is 0 when already full", () => expect(hoursUntilFull([97, 98, 99, 100, 100], 1)).toBe(0));
});

describe("forecastLabel", () => {
  it("formats hours, days and hides far-off dates", () => {
    expect(forecastLabel(null)).toBeNull();
    expect(forecastLabel(0)).toBe("full now");
    expect(forecastLabel(10)).toBe("full in ~10h");
    expect(forecastLabel(24 * 9)).toBe("full in ~9d");
    expect(forecastLabel(24 * 500)).toBeNull();
  });
});
