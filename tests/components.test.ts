import { describe, expect, it } from "vitest";
import { agentState, categorize, componentName, issueLabel } from "../src/lib/components";

describe("component categories", () => {
  it("recognises databases by unit, container or image name", () => {
    expect(categorize("service", "postgresql@14-main.service")).toBe("database");
    expect(categorize("service", "redis-server.service")).toBe("database");
    expect(categorize("container", "api-cache", "redis:7")).toBe("database");
    expect(categorize("container", "web")).toBe("docker");
    expect(categorize("pm2", "api")).toBe("process");
    expect(categorize("timer", "backup.timer")).toBe("service");
    expect(categorize("service", "nginx.service")).toBe("service");
  });
  it("labels issues and names components for humans", () => {
    expect(issueLabel("docker_container")).toBe("Docker container down");
    expect(issueLabel("systemd_service", "database")).toBe("Database unhealthy");
    expect(componentName("pm2_process", "pm2:u/a", { owner: "u", name: "a" })).toBe("u/a");
    expect(componentName("systemd_service", "x", { unit: "nginx.service" })).toBe("nginx.service");
  });
  it("derives agent state from heartbeat age", () => {
    expect(agentState("active", 5)).toBe("connected");
    expect(agentState("active", 200)).toBe("stale");
    expect(agentState("active", 5000)).toBe("offline");
    expect(agentState("pending", null)).toBe("pending");
  });
});
