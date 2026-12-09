import { describe, expect, it } from "vitest";
import { ALL_COMMANDS, COMMAND_COPY, agentAtLeast, agentSupportsServiceActions, dedupeSeconds, isServiceAction } from "../src/lib/agent-commands";

describe("agent command helpers", () => {
  it("compares agent versions; unknown or malformed versions are too old", () => {
    expect(agentAtLeast("0.5.0", "0.5.0")).toBe(true);
    expect(agentAtLeast("0.10.0", "0.5.0")).toBe(true);
    expect(agentAtLeast("1.0.0", "0.5.9")).toBe(true);
    expect(agentAtLeast("0.4.1", "0.5.0")).toBe(false);
    expect(agentAtLeast(null, "0.5.0")).toBe(false);
    expect(agentAtLeast("latest", "0.5.0")).toBe(false);
    expect(agentSupportsServiceActions("v0.5.0")).toBe(true);
  });
  it("tells the new systemd actions from restarts, and gives restarts the longer double-click window", () => {
    expect(["start_service", "stop_service", "reset_failed_service", "daemon_reload"].every(isServiceAction)).toBe(true);
    expect(["restart_service", "restart_container", "restart_pm2"].some(isServiceAction)).toBe(false);
    expect(dedupeSeconds("restart_service")).toBe(300);
    expect(dedupeSeconds("stop_service")).toBe(20);
  });
  it("every command has confirmation text, and stop is marked dangerous", () => {
    for (const c of ALL_COMMANDS) expect(COMMAND_COPY[c].describe("x", "srv").length).toBeGreaterThan(10);
    expect(COMMAND_COPY.stop_service.danger).toBe(true);
    expect(COMMAND_COPY.daemon_reload.describe("systemd", "srv")).toMatch(/does not restart/i);
  });
});
