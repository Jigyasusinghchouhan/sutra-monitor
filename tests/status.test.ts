import { describe, expect, it } from "vitest";
import { checkStatus, componentStatus, incidentStatus, notificationStatus } from "../src/lib/status";

describe("status contract", () => {
  it("maps incidents: open+acknowledged are Open; resolved splits on who resolved it", () => {
    expect(incidentStatus("open", false)).toBe("open"); expect(incidentStatus("acknowledged", false)).toBe("open");
    expect(incidentStatus("resolved", true)).toBe("auto_resolved"); expect(incidentStatus("resolved", false)).toBe("resolved");
  });
  it("maps notification delivery states onto one vocabulary", () => {
    expect(notificationStatus("sending")).toBe("pending"); expect(notificationStatus("exhausted")).toBe("failed");
    expect(notificationStatus("retrying")).toBe("retrying"); expect(notificationStatus("skipped")).toBe("skipped"); expect(notificationStatus("sent")).toBe("sent");
  });
  it("disabled checks are Disabled whatever their last result", () => {
    expect(checkStatus(false, "fail")).toBe("disabled"); expect(checkStatus(true, "ok")).toBe("passing"); expect(checkStatus(true, "fail")).toBe("failing"); expect(checkStatus(true, null)).toBe("unknown");
  });
  it("components are failed > running > stopped", () => {
    expect(componentStatus(true, true)).toBe("failed"); expect(componentStatus(true, false)).toBe("running"); expect(componentStatus(false, false)).toBe("stopped");
  });
});
