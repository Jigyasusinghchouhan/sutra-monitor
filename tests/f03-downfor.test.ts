import { describe, expect, it } from "vitest";
import { downSince, formatDownFor, formatDuration, formatUpFor, tickPeriodFor, toEpochMs } from "../src/lib/features/f03-downfor";

const S = 1000, M = 60 * S, H = 60 * M, D = 24 * H;

describe("F03 formatDuration / formatDownFor", () => {
  it("seconds under a minute", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(999)).toBe("0s");
    expect(formatDuration(45 * S)).toBe("45s");
    expect(formatDownFor(45 * S)).toBe("Down for 45s");
  });
  it("minutes + seconds under an hour, dropping a zero minor unit", () => {
    expect(formatDuration(12 * M + 5 * S)).toBe("12m 5s");
    expect(formatDuration(12 * M)).toBe("12m");
    expect(formatDuration(59 * M + 59 * S)).toBe("59m 59s");
  });
  it("hours + minutes under a day", () => {
    expect(formatDuration(2 * H + 14 * M + 30 * S)).toBe("2h 14m");
    expect(formatDuration(H)).toBe("1h");
    expect(formatDownFor(2 * H + 14 * M)).toBe("Down for 2h 14m");
  });
  it("days + hours beyond a day", () => {
    expect(formatDuration(3 * D + 4 * H + 59 * M)).toBe("3d 4h");
    expect(formatDuration(3 * D)).toBe("3d");
    expect(formatDownFor(3 * D + 4 * H)).toBe("Down for 3d 4h");
  });
  it("compact keeps only the largest unit", () => {
    expect(formatDuration(2 * H + 14 * M, { compact: true })).toBe("2h");
    expect(formatDuration(3 * D + 4 * H, { compact: true })).toBe("3d");
    expect(formatDownFor(12 * M + 5 * S, "Down for", { compact: true })).toBe("Down for 12m");
  });
  it("custom and empty prefixes", () => {
    expect(formatDownFor(45 * S, "Failing for")).toBe("Failing for 45s");
    expect(formatDownFor(45 * S, "")).toBe("45s");
  });
  it("formatUpFor produces Up for ... strings", () => {
    expect(formatUpFor(45 * S)).toBe("Up for 45s");
    expect(formatUpFor(2 * H + 14 * M)).toBe("Up for 2h 14m");
    expect(formatUpFor(14 * D + 6 * H)).toBe("Up for 14d 6h");
    expect(formatUpFor(3 * D + 4 * H, "Up for", { compact: true })).toBe("Up for 3d");
  });
  it("negative, NaN and infinite input never render nonsense", () => {
    expect(formatDuration(-5000)).toBe("0s");
    expect(formatDuration(Number.NaN)).toBe("0s");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("0s");
  });
});

describe("F03 tick cadence and parsing", () => {
  it("ticks every second under an hour, every 30 s after", () => {
    expect(tickPeriodFor(0)).toBe(1000);
    expect(tickPeriodFor(H - 1)).toBe(1000);
    expect(tickPeriodFor(H)).toBe(30000);
    expect(tickPeriodFor(5 * D)).toBe(30000);
  });
  it("toEpochMs accepts ISO strings and Dates, rejects null/invalid", () => {
    const iso = "2026-10-07T10:00:00.000Z";
    expect(toEpochMs(iso)).toBe(Date.parse(iso));
    expect(toEpochMs(new Date(iso))).toBe(Date.parse(iso));
    expect(toEpochMs(null)).toBeNull();
    expect(toEpochMs(undefined)).toBeNull();
    expect(toEpochMs("not a date")).toBeNull();
  });
});

describe("F03 downSince (start of the current failing streak)", () => {
  const t = (min: number) => new Date(Date.UTC(2026, 9, 7, 10, min)).toISOString();

  it("is the first non-ok result after the latest ok", () => {
    expect(downSince([{ status: "ok", at: t(0) }, { status: "ok", at: t(1) }, { status: "fail", at: t(2) }, { status: "fail", at: t(3) }])).toBe(t(2));
  });
  it("ignores earlier streaks that recovered", () => {
    expect(downSince([
      { status: "fail", at: t(0) }, { status: "fail", at: t(1) }, { status: "ok", at: t(2) },
      { status: "fail", at: t(3) }, { status: "fail", at: t(4) },
    ])).toBe(t(3));
  });
  it("counts 'unknown' as non-ok (part of the streak)", () => {
    expect(downSince([{ status: "ok", at: t(0) }, { status: "unknown", at: t(1) }, { status: "fail", at: t(2) }])).toBe(t(1));
  });
  it("falls back to the earliest result when there is no ok", () => {
    expect(downSince([{ status: "fail", at: t(5) }, { status: "fail", at: t(1) }, { status: "fail", at: t(3) }])).toBe(t(1));
  });
  it("is null when the latest result is ok, or there are no results", () => {
    expect(downSince([{ status: "fail", at: t(0) }, { status: "ok", at: t(1) }])).toBeNull();
    expect(downSince([])).toBeNull();
  });
  it("does not depend on input order and accepts Date values", () => {
    const rows = [{ status: "fail", at: new Date(t(4)) }, { status: "ok", at: new Date(t(1)) }, { status: "fail", at: new Date(t(2)) }];
    expect(downSince(rows)).toBe(t(2));
    expect(downSince([...rows].reverse())).toBe(t(2));
  });
  it("skips rows with invalid timestamps", () => {
    expect(downSince([{ status: "ok", at: t(0) }, { status: "fail", at: "garbage" }, { status: "fail", at: t(2) }])).toBe(t(2));
  });
});
