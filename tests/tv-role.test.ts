import { describe, expect, it } from "vitest";
import { roleHas, type Permission } from "../src/lib/authz";

const ALL: Permission[] = ["session", "tv:read", "monitoring:read", "audit:read", "logs:read", "servers:write", "checks:write", "incidents:manage", "maintenance:write", "commands:execute", "settings:manage", "users:manage"];

describe("tv (wall display) role", () => {
  it("can only read what the TV page needs, plus its own session", () => {
    expect(ALL.filter((p) => roleHas("tv", p))).toEqual(["session", "tv:read"]);
  });
  it("cannot read general monitoring data (incidents, checks, logs, audit) or change anything", () => {
    for (const p of ["monitoring:read", "audit:read", "logs:read", "servers:write", "checks:write", "incidents:manage", "maintenance:write", "commands:execute", "settings:manage", "users:manage"] as Permission[]) {
      expect(roleHas("tv", p)).toBe(false);
    }
  });
  it("viewers and admins keep access to the TV data", () => {
    expect(roleHas("viewer", "tv:read")).toBe(true);
    expect(roleHas("admin", "tv:read")).toBe(true);
  });
  it("an unknown role gets nothing", () => {
    expect(roleHas("tvx", "tv:read")).toBe(false);
  });
});
