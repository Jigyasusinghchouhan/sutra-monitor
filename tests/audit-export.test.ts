import { describe, expect, it } from "vitest";
import { csvCell, csvLine, parseRange, EXPORT_MAX_RANGE_DAYS } from "../src/lib/audit-export";

describe("audit export helpers", () => {
  it("neutralises spreadsheet formulas and escapes quotes", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("+1")).toBe("\"'+1\"");
    expect(csvCell({ a: 1 })).toBe("\"{\"\"a\"\":1}\"");
    expect(csvCell(null)).toBe("\"\"");
  });
  it("formats a row", () => {
    expect(csvLine({ id: "1", created_at: "2026-01-01T00:00:00Z", actor_email: null, action: "x", target_type: "t", target_id: null, detail: null })).toBe("\"1\",\"2026-01-01T00:00:00.000Z\",\"system\",\"x\",\"t\",\"\",\"\"\r\n");
  });
  it("validates the range", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    expect(parseRange(null, null, now).ok).toBe(true);
    expect(parseRange("nope", null, now).ok).toBe(false);
    expect(parseRange("2026-05-02", "2026-05-01", now).ok).toBe(false);
    expect(parseRange("2020-01-01", "2026-01-01", now).ok).toBe(false);
    expect(EXPORT_MAX_RANGE_DAYS).toBe(366);
  });
});
