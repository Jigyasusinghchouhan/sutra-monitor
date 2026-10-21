import { describe, expect, it } from "vitest";
import { chipCategory, groupProblemsByServer, summarizeGroups } from "@/lib/features/f02-grouping";
import type { IncidentDto, ServerDto } from "@/lib/api-types";

type F = ServerDto["failing"][number];
const fail = (checkId: string, name: string, checkType = "systemd_service", category: F["category"] = "service"): F =>
  ({ checkId, name, checkType, category, since: "2026-10-07T10:00:00.000Z", acknowledged: false, snoozed: false });
const srv = (id: string, name: string, failing: F[], environment: ServerDto["environment"] = "aws") => ({ id, name, environment, failing });
let n = 0;
const inc = (serverId: string | null, checkId: string, severity: IncidentDto["severity"], status: IncidentDto["status"] = "open") =>
  ({ id: `i${++n}`, serverId, checkId, severity, status, createdAt: "2026-10-07T10:00:00.000Z" });

describe("groupProblemsByServer", () => {
  it("skips healthy servers and returns [] when nothing is wrong", () => {
    expect(groupProblemsByServer([srv("a", "alpha", [])], [])).toEqual([]);
    expect(groupProblemsByServer([srv("a", "alpha", [])], [inc("a", "c1", "critical", "resolved")])).toEqual([]);
  });

  it("attaches open-incident severity to matching chips; failing without an incident counts as warning", () => {
    const [g] = groupProblemsByServer(
      [srv("a", "alpha", [fail("c1", "nginx.service"), fail("c2", "web", "docker_container", "docker")])],
      [inc("a", "c2", "critical"), inc("a", "c1", "info", "resolved")],
    );
    expect(g.failingCount).toBe(2);
    expect(g.openIncidents).toBe(1);
    expect(g.worstSeverity).toBe("critical");
    expect(g.chips.map((c) => [c.name, c.severity, c.category])).toEqual([["web", "critical", "docker"], ["nginx.service", null, "service"]]);
    expect(g.chips[0].incidentId).toBeTruthy();
    expect(g.chips[0].issue).toBe("Docker container down");
  });

  it("uses warning as worst severity when checks fail with no open incident", () => {
    const [g] = groupProblemsByServer([srv("a", "alpha", [fail("c1", "cron.timer", "systemd_timer")])], []);
    expect(g.worstSeverity).toBe("warning");
  });

  it("keeps the worst of info incidents and un-incidented failures", () => {
    const [g] = groupProblemsByServer([srv("a", "alpha", [fail("c1", "x"), fail("c2", "y")])], [inc("a", "c1", "info")]);
    expect(g.worstSeverity).toBe("warning");
    const [h] = groupProblemsByServer([srv("a", "alpha", [fail("c1", "x")])], [inc("a", "c1", "info")]);
    expect(h.worstSeverity).toBe("info");
  });

  it("includes servers with open incidents but no failing component, and ignores server-less incidents", () => {
    const groups = groupProblemsByServer([srv("a", "alpha", []), srv("b", "beta", [])], [inc("a", "c9", "warning"), inc(null, "w1", "critical")]);
    expect(groups.map((g) => [g.serverId, g.failingCount, g.openIncidents, g.worstSeverity])).toEqual([["a", 0, 1, "warning"]]);
  });

  it("sorts by worst severity, then failing count, then open incidents, then name", () => {
    const groups = groupProblemsByServer(
      [
        srv("w1", "warn-one", [fail("a", "a")]),
        srv("w3", "warn-three", [fail("b", "b"), fail("c", "c"), fail("d", "d")]),
        srv("c1", "crit-one", [fail("e", "e")]),
        srv("c2", "crit-two", [fail("f", "f"), fail("g", "g")]),
        srv("zz", "zeta", [fail("h", "h")]),
        srv("aa", "able", [fail("i", "i")]),
      ],
      [inc("c1", "e", "critical"), inc("c2", "f", "critical"), inc("zz", "h", "warning"), inc("zz", "old", "warning")],
    );
    expect(groups.map((g) => g.serverName)).toEqual(["crit-two", "crit-one", "warn-three", "zeta", "able", "warn-one"]);
  });

  it("orders chips critical first, then by name", () => {
    const [g] = groupProblemsByServer([srv("a", "alpha", [fail("1", "zz"), fail("2", "aa"), fail("3", "mm")])], [inc("a", "1", "critical")]);
    expect(g.chips.map((c) => c.name)).toEqual(["zz", "aa", "mm"]);
  });

  it("summarizes totals", () => {
    const groups = groupProblemsByServer([srv("a", "a", [fail("1", "x")]), srv("b", "b", [fail("2", "y"), fail("3", "z")])], [inc("a", "1", "critical")]);
    expect(summarizeGroups(groups)).toEqual({ servers: 2, failing: 3, openIncidents: 1 });
  });
});

describe("chipCategory", () => {
  it("keeps API categories and re-derives 'other' via the shared helpers", () => {
    expect(chipCategory({ category: "docker", checkType: "docker_container", name: "web" })).toBe("docker");
    expect(chipCategory({ category: "other", checkType: "pm2_process", name: "ubuntu/api" })).toBe("process");
    expect(chipCategory({ category: "other", checkType: "docker_container", name: "postgres-main" })).toBe("database");
    expect(chipCategory({ category: "other", checkType: "agent_heartbeat", name: "heartbeat" })).toBe("other");
  });
});
