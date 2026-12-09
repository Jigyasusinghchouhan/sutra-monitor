import { describe, expect, it } from "vitest";
import { isDefaultOsUnit, isMonitorOwnContainer } from "../src/lib/default-units";

describe("isDefaultOsUnit", () => {
  it("flags stock Linux units", () => {
    for (const u of ["systemd-journald.service", "dbus.service", "cron.service", "ssh.service", "sshd.service", "rsyslog.service", "snapd.service",
      "getty@tty1.service", "apt-daily.timer", "logrotate.timer", "fstrim.timer", "unattended-upgrades.service", "cloud-init.service", "networkd-dispatcher.service", "modprobe@drm.service", "apt-news.service", "esm-cache.service", "uuidd.service", "acpid.service", "networking.service"])
      expect(isDefaultOsUnit(u, {}), u).toBe(true);
  });
  it("does not flag what an operator runs", () => {
    for (const u of ["nginx.service", "docker.service", "postgresql.service", "redis-server.service", "myapp.service", "backup.timer", "amazon-cloudwatch-agent.service", "mongod.service", "openvpn.service"])
      expect(isDefaultOsUnit(u, {}), u).toBe(false);
  });
  it("honours MONITOR_IGNORE_UNITS (exact and prefix) and MONITOR_KEEP_UNITS overrides", () => {
    expect(isDefaultOsUnit("nginx.service", { MONITOR_IGNORE_UNITS: "nginx" })).toBe(true);
    expect(isDefaultOsUnit("legacy-worker.service", { MONITOR_IGNORE_UNITS: "legacy-*" })).toBe(true);
    expect(isDefaultOsUnit("ssh.service", { MONITOR_KEEP_UNITS: "ssh" })).toBe(false);
    expect(isDefaultOsUnit("systemd-resolved.service", { MONITOR_KEEP_UNITS: "systemd-resolved*" })).toBe(false);
  });
});

describe("the monitor's own components are hidden", () => {
  it("hides its agent, watchdog and flower-monitor units (service or timer)", () => {
    for (const u of ["monitor-agent.service", "monitor-watchdog.service", "monitor-watchdog.timer", "flower-monitor-alert.timer", "flower-monitor-alert.service"]) expect(isDefaultOsUnit(u)).toBe(true);
  });
  it("does not hide a customer's own services with similar words", () => {
    for (const u of ["payments.service", "nightly-report.timer", "monitoring-dashboard.service", "my-flower-shop.service"]) expect(isDefaultOsUnit(u)).toBe(false);
  });
  it("hides the monitor's containers by name or image, but not other containers", () => {
    expect(isMonitorOwnContainer("sutra-prod-monitor-web-1")).toBe(true);
    expect(isMonitorOwnContainer("sutra-prod-monitor-worker-1", "sutra-monitor-web:968d365afd0a")).toBe(true);
    expect(isMonitorOwnContainer("monitor-agent", "jigyasusinghchouhan/monitor-agent:latest")).toBe(true);
    expect(isMonitorOwnContainer("buildx_buildkit_multiarch0", "moby/buildkit:buildx-stable-1")).toBe(true); // the image-build helper
    expect(isMonitorOwnContainer("monitor-test-pg", "pgvector/pgvector:pg16")).toBe(true); // throwaway test databases never show up
    expect(isMonitorOwnContainer("anything", "sutra-monitor-web:abc")).toBe(true);
    for (const n of ["sutra-api", "redis", "pg-sidecar", "monitoring-app"]) expect(isMonitorOwnContainer(n, "nginx:1.25")).toBe(false);
  });
  it("can be extended and overridden by env", () => {
    expect(isMonitorOwnContainer("tmp-test-db", null, { MONITOR_IGNORE_CONTAINERS: "tmp-*" })).toBe(true);
    expect(isMonitorOwnContainer("sutra-prod-monitor-web-1", null, { MONITOR_KEEP_CONTAINERS: "sutra-prod-monitor-web-1" })).toBe(false);
  });
});
