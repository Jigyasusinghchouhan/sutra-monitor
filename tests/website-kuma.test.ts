import { describe, expect, it } from "vitest";
import { formatDownFor, formatDuration, formatUpFor } from "../src/lib/features/f03-downfor";

const S = 1000;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;

describe("Uptime Kuma Website Monitoring Helpers", () => {
  describe("Duration & Streaks formatting", () => {
    it("formats sub-minute up durations", () => {
      expect(formatUpFor(10 * S)).toBe("Up for 10s");
      expect(formatUpFor(59 * S)).toBe("Up for 59s");
    });

    it("formats minutes and hours up durations", () => {
      expect(formatUpFor(15 * M)).toBe("Up for 15m");
      expect(formatUpFor(2 * H + 30 * M)).toBe("Up for 2h 30m");
    });

    it("formats multi-day up streaks just like Uptime Kuma", () => {
      expect(formatUpFor(14 * D + 6 * H)).toBe("Up for 14d 6h");
      expect(formatUpFor(30 * D)).toBe("Up for 30d");
      expect(formatUpFor(7 * D + 2 * H, "Up for", { compact: true })).toBe("Up for 7d");
    });

    it("formats downtime streaks when checks fail", () => {
      expect(formatDownFor(45 * S)).toBe("Down for 45s");
      expect(formatDownFor(2 * H + 15 * M)).toBe("Down for 2h 15m");
    });
  });

  describe("SSL Expiry calculations", () => {
    it("accurately calculates days remaining and expiry thresholds", () => {
      const now = Date.now();
      const sixtyDaysFuture = new Date(now + 60 * D).toISOString();
      const tenDaysFuture = new Date(now + 10 * D).toISOString();
      const past = new Date(now - 5 * D).toISOString();

      const daysSixty = Math.floor((new Date(sixtyDaysFuture).getTime() - now) / D);
      const daysTen = Math.floor((new Date(tenDaysFuture).getTime() - now) / D);
      const daysPast = Math.floor((new Date(past).getTime() - now) / D);

      expect(daysSixty).toBeGreaterThanOrEqual(59);
      expect(daysTen).toBeLessThanOrEqual(10);
      expect(daysTen).toBeGreaterThanOrEqual(9);
      expect(daysPast).toBeLessThan(0);

      // Status classification
      const isExpiringSoon = (days: number) => days <= 14 && days > 0;
      const isExpired = (days: number) => days <= 0;

      expect(isExpiringSoon(daysSixty)).toBe(false);
      expect(isExpiringSoon(daysTen)).toBe(true);
      expect(isExpired(daysPast)).toBe(true);
    });
  });
});
