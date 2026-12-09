import { describe, expect, it } from "vitest";
import type { ServerDto } from "../src/lib/api-types";
import {
  compareVersions, durationSince, failingPageSize, fleetStats, flattenFailing, formatUptime,
  gridDimensions, groupFailing, isAgentOutdated, isNewFailure, latestAgentVersion, metricTone,
  pageCount, pageOf, sortFailingItems, sortServersForTv, tileHealthTone,
} from "../src/components/features/f08-tv/helpers";

type TileFields = Pick<ServerDto, "healthStatus" | "agentStatus" | "cpuPercent" | "memPercent" | "diskPercent"> & { checks?: { failing: number } };
const tile = (over: Partial<TileFields> = {}): TileFields => ({
  healthStatus: "healthy", agentStatus: "connected", cpuPercent: 10, memPercent: 20, diskPercent: 30, checks: { failing: 0 }, ...over,
});

describe("F08 tile health colour", () => {
  it("healthy + connected + normal usage is good", () => {
    expect(tileHealthTone(tile())).toBe("good");
  });
  it("unhealthy, failing checks or offline agent is critical", () => {
    expect(tileHealthTone(tile({ healthStatus: "unhealthy" }))).toBe("critical");
    expect(tileHealthTone(tile({ agentStatus: "offline" }))).toBe("critical");
    expect(tileHealthTone(tile({ checks: { failing: 2 } }))).toBe("critical");
  });
  it("stale agent or ≥90% usage on a healthy server is warning", () => {
    expect(tileHealthTone(tile({ agentStatus: "stale" }))).toBe("warning");
    expect(tileHealthTone(tile({ diskPercent: 95 }))).toBe("warning");
    expect(tileHealthTone(tile({ cpuPercent: 85 }))).toBe("good");
  });
  it("pending agent or unknown health is unknown", () => {
    expect(tileHealthTone(tile({ agentStatus: "pending" }))).toBe("unknown");
    expect(tileHealthTone(tile({ healthStatus: "unknown" }))).toBe("unknown");
  });
  it("metric bars: <80 good, 80–89 warning, ≥90 critical, null unknown", () => {
    expect(metricTone(null)).toBe("unknown");
    expect(metricTone(79.9)).toBe("good");
    expect(metricTone(80)).toBe("warning");
    expect(metricTone(90)).toBe("critical");
  });
  it("sorts worst first, then by name", () => {
    const servers = [
      { ...tile(), name: "b-ok" },
      { ...tile({ healthStatus: "unhealthy" }), name: "z-bad" },
      { ...tile({ agentStatus: "pending" }), name: "new" },
      { ...tile({ agentStatus: "stale" }), name: "slow" },
      { ...tile(), name: "a-ok" },
      { ...tile({ agentStatus: "offline" }), name: "a-down" },
    ];
    expect(sortServersForTv(servers).map((s) => s.name)).toEqual(["a-down", "z-bad", "slow", "new", "a-ok", "b-ok"]);
  });
  it("puts servers with failing checks first (most failing first), then offline ones", () => {
    const servers = [
      { ...tile({ agentStatus: "offline" }), name: "a-offline" },
      { ...tile({ healthStatus: "unhealthy", checks: { failing: 2 } }), name: "b-two" },
      { ...tile({ healthStatus: "unhealthy", checks: { failing: 9 } }), name: "z-nine" },
      { ...tile(), name: "c-ok" },
    ];
    expect(sortServersForTv(servers).map((s) => s.name)).toEqual(["z-nine", "b-two", "a-offline", "c-ok"]);
  });
});

describe("F08 list helpers", () => {
  it("flattenFailing lists every failing check, longest-failing first", () => {
    const server = (id: string, failing: Array<{ checkId: string; name: string; since: string | null }>) =>
      ({ id, name: `srv-${id}`, environment: "aws", failing: failing.map((f) => ({ ...f, checkType: "systemd", category: "service" })) }) as unknown as ServerDto;
    const rows = flattenFailing([
      server("a", [{ checkId: "c1", name: "nginx", since: "2026-10-07T10:00:00Z" }, { checkId: "c2", name: "cron", since: null }]),
      server("b", [{ checkId: "c3", name: "redis", since: "2026-10-07T08:00:00Z" }]),
    ]);
    expect(rows.map((r) => `${r.serverName}/${r.name}`)).toEqual(["srv-b/redis", "srv-a/nginx", "srv-a/cron"]);
    expect(rows[0].serverId).toBe("b");
  });

  it("durationSince formats elapsed time", () => {
    const now = Date.parse("2026-10-07T12:00:00Z");
    expect(durationSince(null, now)).toBe("–");
    expect(durationSince("garbage", now)).toBe("–");
    expect(durationSince("2026-10-07T11:59:15Z", now)).toBe("45s");
    expect(durationSince("2026-10-07T11:15:00Z", now)).toBe("45m");
    expect(durationSince("2026-10-07T09:46:00Z", now)).toBe("2h 14m");
    expect(durationSince("2026-10-04T08:00:00Z", now)).toBe("3d 4h");
  });
});

describe("F08 fleet roll-up", () => {
  const c = (running: number, failed: number, total: number) => ({ running, failed, total, stopped: total - running - failed });
  const server = (over: Record<string, unknown>) => ({
    id: "s", name: "s", ...tile(), docker: c(0, 0, 0), services: c(0, 0, 0), processes: c(0, 0, 0), databases: c(0, 0, 0), checks: { total: 0, passing: 0, failing: 0, active: 0, disabled: 0 }, failing: [], ...over,
  }) as unknown as ServerDto;

  it("sums components and counts servers by tone; the worst server decides the overall tone", () => {
    const stats = fleetStats([
      server({ docker: c(5, 1, 6), services: c(10, 0, 10), checks: { total: 8, passing: 7, failing: 1, active: 8, disabled: 0 }, healthStatus: "unhealthy" }),
      server({ docker: c(2, 0, 2), processes: c(3, 1, 4), checks: { total: 3, passing: 3, failing: 0, active: 3, disabled: 0 } }),
      server({ agentStatus: "stale" }),
    ]);
    expect(stats.servers).toEqual({ total: 3, ok: 1, warning: 1, critical: 1, unknown: 0 });
    expect(stats.docker).toEqual({ running: 7, failed: 1, total: 8 });
    expect(stats.services).toEqual({ running: 10, failed: 0, total: 10 });
    expect(stats.processes).toEqual({ running: 3, failed: 1, total: 4 });
    expect(stats.failingChecks).toBe(1);
    expect(stats.totalChecks).toBe(11);
    expect(stats.tone).toBe("critical");
  });

  it("tone: good only when every server is good, warning when none is critical, unknown with no servers", () => {
    expect(fleetStats([server({}), server({})]).tone).toBe("good");
    expect(fleetStats([server({}), server({ agentStatus: "stale" })]).tone).toBe("warning");
    expect(fleetStats([]).tone).toBe("unknown");
  });
});

describe("F08 paging", () => {
  const items = [1, 2, 3, 4, 5];
  it("returns a page and wraps around", () => {
    expect(pageOf(items, 0, 2)).toEqual([1, 2]);
    expect(pageOf(items, 2, 2)).toEqual([5]);
    expect(pageOf(items, 3, 2)).toEqual([1, 2]);
    expect(pageOf(items, -1, 2)).toEqual([5]);
    expect(pageOf([], 0, 2)).toEqual([]);
  });
  it("counts pages, at least one", () => {
    expect(pageCount(5, 2)).toBe(3);
    expect(pageCount(0, 12)).toBe(1);
    expect(pageCount(12, 12)).toBe(1);
    expect(pageCount(13, 12)).toBe(2);
  });
});

describe("F08 new / grouped / version helpers", () => {
  const NOW = Date.parse("2026-10-19T12:00:00Z");
  const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
  const f = (serverId: string, name: string, minAgo: number | null, over: Record<string, unknown> = {}) => ({
    checkId: `${serverId}:${name}`, name, checkType: "systemd_service", category: "service", since: minAgo === null ? null : iso(minAgo),
    acknowledged: false, snoozed: false, serverId, serverName: `srv-${serverId}`, environment: "aws", ...over,
  }) as unknown as Parameters<typeof groupFailing>[0][number];

  it("isNewFailure: only within the last hour", () => {
    expect(isNewFailure(iso(10), NOW)).toBe(true);
    expect(isNewFailure(iso(59), NOW)).toBe(true);
    expect(isNewFailure(iso(61), NOW)).toBe(false);
    expect(isNewFailure(null, NOW)).toBe(false);
    expect(isNewFailure(iso(10), 0)).toBe(false);
  });

  it("sortFailingItems: new first, then needs-a-human, then acknowledged/snoozed; longest first inside each", () => {
    const sorted = sortFailingItems([f("a", "old-ack", 500, { acknowledged: true }), f("a", "old", 300), f("a", "older", 900), f("a", "fresh", 5), f("a", "snz", 700, { snoozed: true })], NOW);
    expect(sorted.map((x) => x.name)).toEqual(["fresh", "older", "old", "snz", "old-ack"]);
  });

  it("groupFailing: one group per server, new-failure groups first, then biggest; category and ack counts", () => {
    const groups = groupFailing([
      f("a", "x1", 500), f("a", "x2", 400), f("a", "x3", 300, { acknowledged: true }), f("a", "db", 200, { category: "database" }),
      f("b", "y1", 5), f("c", "z1", 700), f("c", "z2", 600),
    ], NOW);
    expect(groups.map((g) => g.serverId)).toEqual(["b", "a", "c"]);
    const a = groups[1];
    expect(a).toMatchObject({ count: 4, newCount: 0, ackCount: 1, snoozedCount: 0 });
    expect(a.byCategory).toEqual([{ category: "service", count: 3 }, { category: "database", count: 1 }]);
    expect(a.longestSince).toBe(iso(500));
  });

  it("agent versions: latest across the fleet, outdated only when strictly behind and parseable", () => {
    const s = (version: string | null) => ({ agent: { version } }) as unknown as Pick<ServerDto, "agent">;
    expect(latestAgentVersion([s("0.1.0"), s("0.4.1"), s("0.4.0"), s(null), s("junk")])).toBe("0.4.1");
    expect(latestAgentVersion([s(null)])).toBeNull();
    expect(isAgentOutdated("0.4.0", "0.4.1")).toBe(true);
    expect(isAgentOutdated("0.4.1", "0.4.1")).toBe(false);
    expect(isAgentOutdated("v0.10.0", "0.9.9")).toBe(false);
    expect(isAgentOutdated(null, "0.4.1")).toBe(false);
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
  });

  it("gridDimensions adapts intelligently to fleet size up to 16+ servers", () => {
    expect(gridDimensions(1)).toEqual({ cols: 1, rows: 1 });
    expect(gridDimensions(2)).toEqual({ cols: 2, rows: 1 });
    expect(gridDimensions(3)).toEqual({ cols: 3, rows: 1 });
    expect(gridDimensions(4)).toEqual({ cols: 2, rows: 2 });
    expect(gridDimensions(6)).toEqual({ cols: 3, rows: 2 });
    expect(gridDimensions(8)).toEqual({ cols: 4, rows: 2 });
    expect(gridDimensions(10)).toEqual({ cols: 5, rows: 2 });
    expect(gridDimensions(12)).toEqual({ cols: 6, rows: 2 });
    expect(gridDimensions(16)).toEqual({ cols: 4, rows: 4 });
  });

  it("failingPageSize allocates more checks per card when vertical height is abundant", () => {
    expect(failingPageSize(1)).toBe(10);
    expect(failingPageSize(2)).toBe(5);
    expect(failingPageSize(3)).toBe(3);
    expect(failingPageSize(4)).toBe(3);
  });

  it("formatUptime converts seconds to human readable intervals", () => {
    expect(formatUptime(null)).toBe("Active");
    expect(formatUptime(0)).toBe("Active");
    expect(formatUptime(3600)).toBe("1h 0m");
    expect(formatUptime(90000)).toBe("1d 1h");
  });
});
