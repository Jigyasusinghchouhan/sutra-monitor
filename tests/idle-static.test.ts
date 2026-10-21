import { describe, expect, it } from "vitest";
import { isIdleStaticService, serviceStatus } from "../src/lib/component-status";

describe("static (timer-started) services", () => {
  it("inactive + static is idle, shown as running, never stopped", () => {
    expect(isIdleStaticService("service", "inactive", "static")).toBe(true);
    expect(serviceStatus("service", "inactive", false, null, "static")).toBe("running");
  });
  it("an ordinary inactive service is still stopped, and a failed or crash-looping static one still fails", () => {
    expect(serviceStatus("service", "inactive", false, null, "enabled")).toBe("stopped");
    expect(serviceStatus("service", "inactive", false, null)).toBe("stopped");          // enabled state unknown: unchanged behaviour
    expect(serviceStatus("service", "failed", false, null, "static")).toBe("failed");
    expect(serviceStatus("service", "inactive", true, null, "static")).toBe("failed");
  });
  it("timers are not affected", () => {
    expect(isIdleStaticService("timer", "inactive", "static")).toBe(false);
  });
});
