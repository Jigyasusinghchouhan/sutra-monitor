import { describe, expect, it } from "vitest";
import { flowerInstanceNames } from "../apps/worker/src/flower-instances";

const inst = { url: "https://x/", required_workers: "w", environment: "stage" };

describe("flowerInstanceNames", () => {
  it("includes a new complete section without editing the instances= line", () => {
    expect(flowerInstanceNames({ flower: { instances: "stage4,stage6" }, stage4: inst, stage6: inst, stage1: inst })).toEqual(["stage4", "stage6", "stage1"]);
  });
  it("keeps the listed order first, ignores reserved sections and incomplete ones", () => {
    const cfg = { flower: { instances: "b,a" }, a: inst, b: inst, thresholds: { ...inst }, smtp: { ...inst }, half: { url: "https://y/" } };
    expect(flowerInstanceNames(cfg)).toEqual(["b", "a"]);
  });
  it("works with no instances= line at all", () => {
    expect(flowerInstanceNames({ flower: {}, only: inst })).toEqual(["only"]);
  });
});
