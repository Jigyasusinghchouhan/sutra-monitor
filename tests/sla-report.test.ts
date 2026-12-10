import { describe, expect, it } from "vitest";
import { buildSlaReport, reportToCsv, reportToHtml, type Queryable } from "../apps/worker/src/sla-report";

const D = (s: string) => new Date(s);
const range = { start: D("2026-01-01T00:00:00Z"), end: D("2026-01-11T00:00:00Z") }; // 240 h

function fake(opts: { incidents: Array<Record<string, unknown>>; maintenance?: Array<Record<string, unknown>> }): Queryable {
  const checks = [
    { id: "c1", name: "web", type: "http", serverId: "s1", serverName: "srv-a", tags: ["prod"], createdAt: D("2025-12-01T00:00:00Z") },
    { id: "c2", name: "db", type: "tcp", serverId: "s1", serverName: "srv-a", tags: ["prod"], createdAt: D("2026-01-06T00:00:00Z") }, // created mid-range: 120 h measured
    { id: "c3", name: "<b>x</b>", type: "http", serverId: null, serverName: null, tags: [], createdAt: D("2026-02-01T00:00:00Z") }, // after range: no data
  ];
  return {
    query: async (sql: string) => {
      if (sql.includes("sla_settings")) return { rows: [{ pct: 99.5 }] };
      if (sql.includes("FROM checks")) return { rows: checks };
      if (sql.includes("FROM incidents")) return { rows: opts.incidents };
      if (sql.includes("maintenance_windows")) return { rows: opts.maintenance ?? [] };
      throw new Error(`unexpected query ${sql}`);
    },
  };
}

describe("buildSlaReport", () => {
  it("computes per-check, group and overall figures with overlaps, maintenance and no-data checks", async () => {
    const r = await buildSlaReport(fake({
      incidents: [
        // c1: two overlapping incidents 10:00-14:00 and 12:00-16:00 on Jan 2 => 6 h union; one opened before the range, resolved inside (Dec 31 20:00 - Jan 1 04:00 => 4 h clipped)
        { checkId: "c1", severity: "critical", openedAt: D("2026-01-02T10:00:00Z"), resolvedAt: D("2026-01-02T14:00:00Z") },
        { checkId: "c1", severity: "warning", openedAt: D("2026-01-02T12:00:00Z"), resolvedAt: D("2026-01-02T16:00:00Z") },
        { checkId: "c1", severity: "critical", openedAt: D("2025-12-31T20:00:00Z"), resolvedAt: D("2026-01-01T04:00:00Z") },
        { checkId: "c2", severity: "critical", openedAt: D("2026-01-08T00:00:00Z"), resolvedAt: null }, // open: runs to range end => 72 h
        { checkId: "gone", severity: "info", openedAt: D("2026-01-02T00:00:00Z"), resolvedAt: null }, // archived check: ignored
      ],
      maintenance: [{ scope: "check", serverId: null, checkId: "c1", startsAt: D("2026-01-02T15:00:00Z"), endsAt: D("2026-01-02T20:00:00Z") }], // excludes 15:00-16:00 of downtime + 5 h measured
    }), range);
    const c1 = r.checks.find((c) => c.id === "c1")!;
    expect(c1.downMs).toBe((4 + 5) * 3_600_000); // 4 h (clipped) + 10:00-15:00
    expect(c1.excludedMs).toBe(5 * 3_600_000);
    expect(c1.uptimePct).toBeCloseTo(((240 - 5 - 9) / (240 - 5)) * 100, 9);
    const c2 = r.checks.find((c) => c.id === "c2")!;
    expect(c2.downMs).toBe(72 * 3_600_000);
    expect(c2.uptimePct).toBeCloseTo(((120 - 72) / 120) * 100, 9);
    expect(c2.mttrMs).toBeNull(); // only an ongoing outage
    expect(r.checks.find((c) => c.id === "c3")!.uptimePct).toBeNull();
    expect(r.servers).toHaveLength(1);
    expect(r.servers[0].outageCount).toBe(3);
    expect(r.tags[0].name).toBe("prod");
    expect(r.overall.uptimePct).toBeCloseTo((c1.uptimePct! + c2.uptimePct!) / 2, 9);
    expect(r.outages.some((o) => o.ongoing && o.checkId === "c2")).toBe(true);
    // severity / noise count incidents OPENED in range only (the Dec 31 one and the archived one are excluded)
    expect(r.incidentsBySeverity).toEqual({ info: 0, warning: 1, critical: 2 });
    expect(r.noisiest[0]).toMatchObject({ checkId: "c1", incidents: 2 });
  });

  it("an empty range of incidents gives 100 % where measured and escapes HTML", async () => {
    const r = await buildSlaReport(fake({ incidents: [] }), range);
    expect(r.overall.uptimePct).toBe(100);
    const html = reportToHtml(r);
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(reportToCsv(r)).toContain("\r\n");
  });
});
