import { describe, expect, it } from "vitest";
import * as web from "../src/lib/components";
import * as worker from "../apps/worker/src/describe";
import { failureDetails, failureSummaryLine } from "../apps/worker/src/describe";

// The worker cannot import src/lib (its tsconfig rootDir), so describe.ts mirrors a few helpers. They must never drift.
describe("worker describe.ts mirrors src/lib/components.ts", () => {
  const types = ["systemd_service", "systemd_timer", "docker_container", "pm2_process", "agent_heartbeat", "website", "ssl", "other"];
  const names: Array<[string, Record<string, unknown>]> = [["redis.service", { unit: "redis.service" }], ["web", { container: "web" }], ["pm2:u/api", { owner: "u", name: "api" }], ["x", { url: "https://x" }], ["y", { hostname: "y.com" }], ["plain", {}]];
  it("issueLabel / componentName / category agree for every type and name", () => {
    for (const t of types) for (const [name, config] of names) {
      const kind = web.CHECK_TYPE_TO_KIND[t];
      const webCat = kind ? web.categorize(kind, web.componentName(t, name, config)) : "other";
      expect(worker.checkCategory(t, name, config)).toBe(webCat);
      expect(worker.componentName(t, name, config)).toBe(web.componentName(t, name, config));
      expect(worker.issueLabel(t, webCat === "other" ? undefined : webCat)).toBe(web.issueLabel(t, webCat === "other" ? undefined : webCat));
    }
    expect(worker.checkCategory("docker_container", "app", { container: "app" }, "postgres:16")).toBe("database");
  });
  it("failureDetails keeps the last 5 log lines, redacts secrets and summarises", () => {
    const f = failureDetails({ state: "failed", restarts: 2, recentLogs: Array.from({ length: 9 }, (_, i) => `line ${i} password=abc`) });
    expect(f.logExcerpt).toHaveLength(5); expect(f.logExcerpt[4]).toBe("line 8 password=[redacted]");
    expect(failureSummaryLine(f)).toBe("state: failed · 2 restarts");
    expect(failureSummaryLine(failureDetails(null))).toBeNull();
  });
});
