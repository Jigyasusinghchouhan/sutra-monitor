import { describe, expect, it } from "vitest";
import {
  buildTimeline, clampTimelineLimit, componentNameFromDetail, countByFilter, filterTimeline, isTimelineFilter, mapAudit, mapCommand,
  mapIncidentEvent, mapStatusEvent, mergeTimeline, newEntryIds, relativeTime, toIso, TIMELINE_STATUS_EVENT_TYPES,
} from "../src/lib/features/f06-timeline";
import type { TimelineEntry } from "../src/lib/features/f06-types";

const SERVER = "11111111-1111-4111-8111-111111111111";
const at = (minutesAgo: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, 0) - minutesAgo * 60_000);
const entry = (id: string, minutesAgo: number, category: TimelineEntry["category"]): TimelineEntry =>
  ({ id, at: at(minutesAgo).toISOString(), kind: "other", category, title: id, detail: null });

describe("F06 limit clamp", () => {
  it("defaults to 50 and clamps to 1..200", () => {
    expect(clampTimelineLimit(null)).toBe(50);
    expect(clampTimelineLimit(undefined)).toBe(50);
    expect(clampTimelineLimit("")).toBe(50);
    expect(clampTimelineLimit("abc")).toBe(50);
    expect(clampTimelineLimit("0")).toBe(1);
    expect(clampTimelineLimit("-5")).toBe(1);
    expect(clampTimelineLimit("10")).toBe(10);
    expect(clampTimelineLimit("999")).toBe(200);
    expect(clampTimelineLimit("25.7")).toBe(25);
  });
});

describe("F06 toIso", () => {
  it("accepts Date and string, rejects garbage", () => {
    expect(toIso(new Date("2026-01-01T00:00:00Z"))).toBe("2026-01-01T00:00:00.000Z");
    expect(toIso("2026-01-01T00:00:00Z")).toBe("2026-01-01T00:00:00.000Z");
    expect(toIso("not a date")).toBeNull();
    expect(toIso(null)).toBeNull();
  });
});

describe("F06 status_events mapping", () => {
  it("reads only the service/docker/agent types (incidents come from the incidents table)", () => {
    expect([...TIMELINE_STATUS_EVENT_TYPES].sort()).toEqual(["agent.connected", "agent.disconnected", "docker.failed", "docker.recovered", "service.failed", "service.recovered"]);
  });
  it("maps failures and recoveries with the component in the title", () => {
    const failed = mapStatusEvent({ id: "7", at: at(1), type: "service.failed", subject: "nginx.service", detail: "inactive (dead)" });
    expect(failed).toEqual({ id: "se-7", at: at(1).toISOString(), kind: "service.failed", category: "failure", title: "Service failed: nginx.service", detail: "inactive (dead)" });
    expect(mapStatusEvent({ id: "8", at: at(0), type: "docker.recovered", subject: "web", detail: "Back to normal" })).toMatchObject({ kind: "docker.recovered", category: "recovery", title: "Container recovered: web" });
  });
  it("agent events drop the (redundant) server name; the very first heartbeat is info, not a recovery", () => {
    expect(mapStatusEvent({ id: "1", at: at(5), type: "agent.disconnected", subject: "web-1", detail: "No heartbeat for 700s" })).toMatchObject({ category: "failure", title: "Agent disconnected" });
    expect(mapStatusEvent({ id: "2", at: at(4), type: "agent.connected", subject: "web-1", detail: "Heartbeat resumed" })).toMatchObject({ category: "recovery", title: "Agent connected" });
    expect(mapStatusEvent({ id: "3", at: at(9), type: "agent.connected", subject: null, detail: "First heartbeat received" })).toMatchObject({ category: "info" });
  });
  it("unknown types become info; invalid times are dropped", () => {
    expect(mapStatusEvent({ id: "4", at: at(1), type: "server.health_changed", subject: "web-1", detail: "healthy -> unhealthy" })).toMatchObject({ kind: "other", category: "info" });
    expect(mapStatusEvent({ id: "5", at: "nope", type: "service.failed", subject: "x", detail: null })).toBeNull();
  });
});

describe("F06 incident mapping", () => {
  const base = { incidentId: "abc", checkName: "nginx.service", severity: "critical", summary: "Service down", actorEmail: "a@x" };
  it("opened = failure with severity + summary, links to the incident", () => {
    expect(mapIncidentEvent({ ...base, kind: "incident.opened", at: at(3) })).toEqual({
      id: "inc-abc-opened", at: at(3).toISOString(), kind: "incident.opened", category: "failure", title: "Incident opened: nginx.service", detail: "Critical · Service down", href: "/incidents/abc",
    });
  });
  it("acknowledged = action by someone; auto-resolved and resolved = recovery", () => {
    expect(mapIncidentEvent({ ...base, kind: "incident.acknowledged", at: at(2) })).toMatchObject({ id: "inc-abc-acknowledged", category: "action", detail: "by a@x" });
    expect(mapIncidentEvent({ ...base, kind: "incident.auto_resolved", at: at(1), actorEmail: null })).toMatchObject({ id: "inc-abc-auto_resolved", category: "recovery", title: "Incident auto-resolved: nginx.service", detail: "Check recovered" });
    expect(mapIncidentEvent({ ...base, kind: "incident.resolved", at: at(1) })).toMatchObject({ category: "recovery", detail: "by a@x" });
    expect(mapIncidentEvent({ ...base, kind: "incident.resolved", at: at(1), actorEmail: null })).toMatchObject({ detail: null });
  });
  it("ignores unknown kinds", () => {
    expect(mapIncidentEvent({ ...base, kind: "incident.weird", at: at(1) })).toBeNull();
  });
});

describe("F06 agent_commands mapping", () => {
  it("restart of a service / container", () => {
    expect(mapCommand({ id: "c1", at: at(1), commandType: "restart_service", target: "nginx.service", status: "done", completedAt: at(0), resultDetail: null, actorEmail: "a@x" }))
      .toEqual({ id: "cmd-c1", at: at(1).toISOString(), kind: "restart.requested", category: "action", title: "Restart requested: nginx.service", detail: "service · Done · by a@x" });
    expect(mapCommand({ id: "c2", at: at(1), commandType: "restart_container", target: "web", status: "failed", completedAt: null, resultDetail: "no such container", actorEmail: null }))
      .toMatchObject({ detail: "container · Failed · no such container" });
  });
  it("pm2 targets split owner:name", () => {
    expect(mapCommand({ id: "c3", at: at(1), commandType: "restart_pm2", target: "deploy:api", status: "in_progress", completedAt: null, resultDetail: null, actorEmail: null }))
      .toMatchObject({ title: "Restart requested: api", detail: "PM2 process (user deploy) · In progress" });
  });
});

describe("F06 audit_log mapping", () => {
  const row = (action: string, detail: unknown, extra: Partial<{ targetType: string; targetId: string | null; checkName: string | null; actorEmail: string | null }> = {}) =>
    ({ id: "9", at: at(1), action, targetType: "server", targetId: SERVER, detail, actorEmail: "a@x", checkName: null, ...extra });

  it("component monitoring toggles name the component and never echo the ip", () => {
    expect(componentNameFromDetail({ kind: "service", unit: "nginx.service", ip: "10.0.0.1" })).toBe("nginx.service");
    expect(componentNameFromDetail({ ip: "10.0.0.1" })).toBeNull();
    const on = mapAudit(row("component.monitor_on", { kind: "container", container: "web", ip: "10.0.0.1" }), SERVER)!;
    expect(on).toMatchObject({ id: "audit-9", kind: "monitoring.on", category: "action", title: "Monitoring turned on: web", detail: "container · by a@x", href: `/servers/${SERVER}?tab=configuration` });
    expect(JSON.stringify(on)).not.toContain("10.0.0.1");
    expect(mapAudit(row("component.monitor_off", { kind: "service", unit: "cron.service" }), SERVER)).toMatchObject({ kind: "monitoring.off", title: "Monitoring turned off: cron.service" });
  });
  it("configuration updates summarize fields, category switches and component toggles", () => {
    const e = mapAudit(row("server.configuration_update", { fieldsChanged: ["displayName", "checkIntervalSec"], monitoring: { docker: { on: false, checks: 3, added: 0 } }, components: [{ kind: "service", unit: "a.service", monitor: true }], ip: "1.2.3.4" }), SERVER)!;
    expect(e.kind).toBe("config.changed");
    expect(e.title).toBe("Configuration changed");
    expect(e.detail).toBe("Changed display name, check interval sec; docker monitoring off; Monitoring on: a.service · by a@x");
    const many = mapAudit(row("server.configuration_update", { components: [{ kind: "service", unit: "a", monitor: true }, { kind: "service", unit: "b", monitor: false }] }), SERVER)!;
    expect(many.detail).toBe("2 components toggled (1 on, 1 off) · by a@x");
  });
  it("check changes use the joined check name and link to the check (except once removed)", () => {
    expect(mapAudit(row("check.update", { fieldsChanged: ["intervalSec"] }, { targetType: "check", targetId: "c-1", checkName: "nginx" }), SERVER))
      .toMatchObject({ title: "Check updated: nginx", detail: "Changed interval sec · by a@x", href: "/checks/c-1" });
    const removed = mapAudit(row("check.delete", { name: "old" }, { targetType: "check", targetId: "c-2", checkName: null }), SERVER)!;
    expect(removed.title).toBe("Check removed: old");
    expect(removed.href).toBeUndefined();
  });
  it("unknown actions are humanized", () => {
    expect(mapAudit(row("server.something_new", null, { actorEmail: null }), SERVER)).toMatchObject({ title: "Server something new", detail: null, category: "action" });
  });
});

describe("F06 merge + filters", () => {
  const list = [entry("a", 5, "failure"), entry("b", 1, "recovery"), entry("c", 3, "action"), entry("d", 2, "info")];

  it("merges newest first, de-duplicates by id, drops nulls, caps at limit", () => {
    const merged = mergeTimeline([[list[0], null, list[1]], [list[2], list[0]], [list[3]]], 3);
    expect(merged.map((e) => e.id)).toEqual(["b", "d", "c"]);
  });
  it("is stable for identical timestamps", () => {
    const x = entry("x", 1, "info"), y = entry("y", 1, "info");
    expect(mergeTimeline([[x, y]], 10).map((e) => e.id)).toEqual(mergeTimeline([[y, x]], 10).map((e) => e.id));
  });
  it("filters by category; All keeps info rows", () => {
    expect(filterTimeline(list, "all")).toHaveLength(4);
    expect(filterTimeline(list, "failures").map((e) => e.id)).toEqual(["a"]);
    expect(filterTimeline(list, "recoveries").map((e) => e.id)).toEqual(["b"]);
    expect(filterTimeline(list, "actions").map((e) => e.id)).toEqual(["c"]);
    expect(countByFilter(list)).toEqual({ all: 4, failures: 1, recoveries: 1, actions: 1 });
  });
  it("validates filter values", () => {
    expect(isTimelineFilter("failures")).toBe(true);
    expect(isTimelineFilter("")).toBe(false);
    expect(isTimelineFilter(undefined)).toBe(false);
  });
  it("buildTimeline combines every source", () => {
    const out = buildTimeline({
      statusEvents: [{ id: "1", at: at(4), type: "service.failed", subject: "nginx", detail: "x" }],
      incidents: [{ incidentId: "i", kind: "incident.opened", at: at(3), checkName: "nginx", severity: "critical", summary: null, actorEmail: null }],
      commands: [{ id: "c", at: at(2), commandType: "restart_service", target: "nginx.service", status: "pending", completedAt: null, resultDetail: null, actorEmail: null }],
      audit: [{ id: "9", at: at(1), action: "component.monitor_off", targetType: "server", targetId: SERVER, detail: { kind: "service", unit: "nginx" }, actorEmail: null, checkName: null }],
    }, SERVER, 50);
    expect(out.map((e) => e.kind)).toEqual(["monitoring.off", "restart.requested", "incident.opened", "service.failed"]);
  });
});

describe("F06 relative time + new rows", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  it("formats relative times", () => {
    expect(relativeTime("2026-01-01T11:59:50Z", now)).toBe("just now");
    expect(relativeTime("2026-01-01T12:00:30Z", now)).toBe("just now"); // clock skew
    expect(relativeTime("2026-01-01T11:55:00Z", now)).toBe("5m ago");
    expect(relativeTime("2026-01-01T09:00:00Z", now)).toBe("3h ago");
    expect(relativeTime("2025-12-30T12:00:00Z", now)).toBe("2d ago");
    expect(relativeTime("garbage", now)).toBe("–");
  });
  it("newEntryIds is empty on the first load and lists appended ids after", () => {
    const a = entry("a", 2, "info"), b = entry("b", 1, "info");
    expect(newEntryIds(null, [a, b]).size).toBe(0);
    expect([...newEntryIds([a], [b, a])]).toEqual(["b"]);
  });
});
