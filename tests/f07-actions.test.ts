import { describe, expect, it } from "vitest";
import type { DockerDto, ServiceDto } from "../src/lib/api-types";
import {
  buildActionItems, buildPickerTargets, copyValuesFor, filterPickerTargets, groupActionItems, isAdminRole, isIpAddress,
  monitoringConfirmText, monitoringDoneText, pm2Target, restartConfirmText, wrapIndex, type CopyValues,
} from "../src/components/features/f07-actions/helpers";

const COPY: CopyValues = { ip: "10.0.0.4", hostname: "web-1", id: "0b6c8f5e-1d2a-4c3b-9e8f-7a6b5c4d3e2f" };
const MON = { docker: true, services: false, processes: true };

const agent = (over: Partial<{ ip: string | null; hostname: string | null }> = {}) => ({
  version: null, hostname: null, ip: null, os: null, uptimeSec: null, cpuPercent: null, memMb: null, lastError: null, lastErrorAt: null, ...over,
});

const container = (name: string, over: Partial<DockerDto> = {}): DockerDto => ({
  name, image: `${name}:latest`, status: "running", rawStatus: null, health: null, ports: null, cpuPercent: null, memPercent: null,
  restartCount: null, uptime: null, error: null, category: "docker", monitored: true, checkId: null, updatedAt: "2026-10-07T00:00:00Z", ...over,
});
const service = (kind: ServiceDto["kind"], name: string, over: Partial<ServiceDto> = {}): ServiceDto => ({
  kind, name, owner: null, status: "running", rawState: null, enabledState: null, restartCount: null, uptime: null, error: null,
  category: kind === "process" ? "process" : "service", monitored: true, checkId: null, updatedAt: "2026-10-07T00:00:00Z", ...over,
});

describe("F07 role handling", () => {
  it("only treats admin as able to act", () => {
    expect(isAdminRole("admin")).toBe(true);
    expect(isAdminRole("viewer")).toBe(false);
    expect(isAdminRole(null)).toBe(false);
    expect(isAdminRole("operator")).toBe(false);
  });

  it("gives viewers read-only items only (copy + links)", () => {
    const items = buildActionItems({ role: "viewer", copy: COPY, monitoring: MON });
    expect(items.map((i) => i.id)).toEqual(["copy-ip", "copy-hostname", "copy-id", "open-agents"]);
    expect(items.every((i) => i.readOnly)).toBe(true);
  });

  it("is read-only while the role is still unknown", () => {
    const items = buildActionItems({ role: null, copy: COPY, monitoring: null });
    expect(items.some((i) => !i.readOnly)).toBe(false);
  });

  it("gives admins every action in group order", () => {
    const items = buildActionItems({ role: "admin", copy: COPY, monitoring: MON });
    expect(items.map((i) => i.id)).toEqual([
      "restart", "logs", "monitor:docker", "monitor:services", "monitor:processes",
      "copy-ip", "copy-hostname", "copy-id", "open-agents", "enroll",
    ]);
    expect(groupActionItems(items).map((g) => g.group)).toEqual(["Operate", "Monitoring", "Copy", "Go to", "Admin"]);
    expect(items.find((i) => i.id === "open-agents")?.href).toBe("/agents");
  });
});

describe("F07 monitoring items", () => {
  it("reflect the category switches", () => {
    const items = buildActionItems({ role: "admin", copy: COPY, monitoring: MON });
    const mon = items.filter((i) => i.group === "Monitoring");
    expect(mon.map((i) => [i.label, i.checked, i.hint, i.kind])).toEqual([
      ["Docker monitoring", true, "ON", "toggle"],
      ["Services monitoring", false, "OFF", "toggle"],
      ["PM2 monitoring", true, "ON", "toggle"],
    ]);
    expect(mon.every((i) => !i.disabled)).toBe(true);
  });

  it("are disabled until the configuration has loaded, and while busy", () => {
    const loading = buildActionItems({ role: "admin", copy: COPY, monitoring: null }).filter((i) => i.group === "Monitoring");
    expect(loading.every((i) => i.disabled && i.hint === "Loading…" && i.checked === undefined)).toBe(true);
    const busy = buildActionItems({ role: "admin", copy: COPY, monitoring: MON, busy: true });
    expect(busy.filter((i) => i.group === "Monitoring" || i.id === "restart" || i.id === "enroll").every((i) => i.disabled)).toBe(true);
    expect(busy.find((i) => i.id === "copy-ip")?.disabled).toBe(false);
  });

  it("explain what ON and OFF do", () => {
    expect(monitoringConfirmText("docker", true, "web-1")).toMatch(/Docker monitoring ON for web-1/);
    expect(monitoringConfirmText("processes", false, "web-1")).toMatch(/PM2 monitoring OFF/);
    expect(monitoringDoneText("services", false)).toBe("Services monitoring OFF.");
  });
});

describe("F07 copy values", () => {
  it("disables copy items with nothing to copy", () => {
    const items = buildActionItems({ role: "viewer", copy: { ip: null, hostname: null, id: COPY.id }, monitoring: null });
    expect(items.find((i) => i.id === "copy-ip")).toMatchObject({ disabled: true, hint: "Not reported" });
    expect(items.find((i) => i.id === "copy-hostname")).toMatchObject({ disabled: true });
    expect(items.find((i) => i.id === "copy-id")).toMatchObject({ disabled: false, hint: "0b6c8f5e…" });
  });

  it("recognises IP addresses", () => {
    expect(isIpAddress("10.0.0.4")).toBe(true);
    expect(isIpAddress("256.0.0.1")).toBe(false);
    expect(isIpAddress("fe80::1")).toBe(true);
    expect(isIpAddress("web-1.internal")).toBe(false);
    expect(isIpAddress("")).toBe(false);
  });

  it("prefers the agent's values and falls back to the host label", () => {
    expect(copyValuesFor({ id: "s1", hostLabel: "10.1.2.3", agent: agent({ hostname: "box" }) })).toEqual({ ip: "10.1.2.3", hostname: "box", id: "s1" });
    expect(copyValuesFor({ id: "s1", hostLabel: "db.example.com", agent: agent() })).toEqual({ ip: null, hostname: "db.example.com", id: "s1" });
    expect(copyValuesFor({ id: "s1", hostLabel: "10.1.2.3", agent: agent({ ip: "172.16.0.9", hostname: "h" }) })).toEqual({ ip: "172.16.0.9", hostname: "h", id: "s1" });
  });
});

describe("F07 component picker", () => {
  const targets = buildPickerTargets(
    [container("web"), container("api", { status: "failed", checkId: "c-api" })],
    [
      service("service", "nginx.service"),
      service("timer", "backup.timer"),
      service("service", "monitor-agent.service"),
      service("process", "worker", { owner: "deploy" }),
      service("process", "orphan"),
    ],
  );

  it("builds the same request shape as the dashboard restart buttons", () => {
    const byKey = Object.fromEntries(targets.map((t) => [t.key, t]));
    expect(byKey["container:api"]).toMatchObject({ restart: "restart_container", target: "api", logType: "docker_container", checkId: "c-api" });
    expect(byKey["service:nginx.service"]).toMatchObject({ restart: "restart_service", target: "nginx.service", logType: "systemd_service" });
    expect(byKey["timer:backup.timer"]).toMatchObject({ restart: "restart_service", logType: "systemd_timer" });
    expect(byKey["process:deploy:worker"]).toMatchObject({ restart: "restart_pm2", target: "deploy:worker", logType: "pm2_process", label: "worker" });
    expect(pm2Target("deploy", "worker")).toBe("deploy:worker");
  });

  it("orders by group, failed first", () => {
    expect(targets.map((t) => t.key).slice(0, 2)).toEqual(["container:api", "container:web"]);
    expect(targets.map((t) => t.group)).toEqual(["Containers", "Containers", "Services", "Services", "Services", "PM2 processes", "PM2 processes"]);
  });

  it("drops targets the commands endpoint would refuse, in restart mode only", () => {
    const restartable = filterPickerTargets(targets, "restart", "").map((t) => t.key);
    expect(restartable).not.toContain("service:monitor-agent.service");
    expect(restartable).not.toContain("process::orphan");
    const loggable = filterPickerTargets(targets, "logs", "").map((t) => t.key);
    expect(loggable).toContain("service:monitor-agent.service");
    expect(loggable).toContain("process::orphan");
  });

  it("matches every search term", () => {
    expect(filterPickerTargets(targets, "logs", "deploy work").map((t) => t.key)).toEqual(["process:deploy:worker"]);
    expect(filterPickerTargets(targets, "logs", "FAILED").map((t) => t.key)).toEqual(["container:api"]);
    expect(filterPickerTargets(targets, "restart", "nothing-matches")).toEqual([]);
  });

  it("uses the dashboard's confirm wording", () => {
    expect(restartConfirmText("nginx.service", "web-1")).toBe("Restart nginx.service on web-1? This runs immediately.");
  });
});

describe("F07 keyboard helpers", () => {
  it("wraps arrow navigation", () => {
    expect(wrapIndex(0, 1, 3)).toBe(1);
    expect(wrapIndex(2, 1, 3)).toBe(0);
    expect(wrapIndex(0, -1, 3)).toBe(2);
    expect(wrapIndex(-1, 1, 3)).toBe(0);
    expect(wrapIndex(-1, -1, 3)).toBe(2);
    expect(wrapIndex(0, 1, 0)).toBe(-1);
  });
});
