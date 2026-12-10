import { describe, expect, it } from "vitest";
import { evaluateQuorum, majority, type LocationObservation } from "../apps/worker/src/quorum";

const obs = (id: string, status: LocationObservation["status"], ageSec = 5): LocationObservation => ({ id, name: id, status, ageSec });

describe("evaluateQuorum", () => {
  it("computes majority", () => {
    expect([1, 2, 3, 4, 5].map(majority)).toEqual([1, 2, 2, 3, 3]);
  });
  it("is DOWN when a majority fails by default", () => {
    expect(evaluateQuorum([obs("a", "fail"), obs("b", "fail"), obs("c", "ok")], null, 120).status).toBe("fail");
  });
  it("is UP when only a minority fails (false positive suppressed)", () => {
    const v = evaluateQuorum([obs("a", "fail"), obs("b", "ok"), obs("c", "ok")], null, 120);
    expect(v).toMatchObject({ status: "ok", failing: 1, required: 2, reporting: 3 });
  });
  it("two locations need both to fail by default", () => {
    expect(evaluateQuorum([obs("a", "fail"), obs("b", "ok")], undefined, 120).status).toBe("ok");
    expect(evaluateQuorum([obs("a", "fail"), obs("b", "fail")], undefined, 120).status).toBe("fail");
  });
  it("honours an explicit quorum of 1 (any location)", () => {
    expect(evaluateQuorum([obs("a", "fail"), obs("b", "ok"), obs("c", "ok")], 1, 120).status).toBe("fail");
  });
  it("clamps a quorum larger than the reporting locations", () => {
    expect(evaluateQuorum([obs("a", "fail"), obs("b", "fail")], 5, 120)).toMatchObject({ status: "fail", required: 2 });
  });
  it("ignores stale and unknown results", () => {
    const v = evaluateQuorum([obs("a", "fail"), obs("b", "ok", 900), obs("c", "unknown")], null, 120);
    expect(v).toMatchObject({ status: "fail", reporting: 1, required: 1 });
  });
  it("is unknown when nothing reported", () => {
    expect(evaluateQuorum([obs("a", "ok", 900)], null, 120).status).toBe("unknown");
    expect(evaluateQuorum([], null, 120).status).toBe("unknown");
  });
});
