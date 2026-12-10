import { describe, expect, it } from "vitest";
import { describeCondition, evaluateRule, replayRule, validateRuleInput, type MetricPoint, type RuleSpec } from "../apps/worker/src/alert-rule-eval";

const MIN = 60_000;
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
/** one point per minute for the `minutes` ending at NOW, value from fn(minutesAgo) */
const series = (minutes: number, fn: (ago: number) => number): MetricPoint[] =>
  Array.from({ length: minutes + 1 }, (_, i) => ({ t: NOW - (minutes - i) * MIN, v: fn(minutes - i) }));

const gt = (value: number, durationMinutes: number): RuleSpec => ({ condition: { kind: "threshold", op: ">", value }, durationMinutes });

describe("threshold", () => {
  it("fires when every sample in the duration breaches and history covers it", () => {
    expect(evaluateRule(gt(80, 5), series(10, () => 90), NOW).firing).toBe(true);
  });
  it("does not fire when one sample in the window dips below", () => {
    expect(evaluateRule(gt(80, 5), series(10, (ago) => (ago === 3 ? 50 : 90)), NOW).firing).toBe(false);
  });
  it("does not fire from a breach shorter than the duration", () => {
    expect(evaluateRule(gt(80, 5), series(10, (ago) => (ago <= 2 ? 95 : 40)), NOW).firing).toBe(false);
  });
  it("does not fire when history is shorter than the duration", () => {
    expect(evaluateRule(gt(80, 10), series(3, () => 99), NOW).firing).toBe(false);
  });
  it("duration 0 fires on the latest sample", () => {
    expect(evaluateRule(gt(80, 0), series(2, () => 81), NOW).firing).toBe(true);
  });
  it("duration 0 judges a bucket that started seconds before now", () => {
    expect(evaluateRule(gt(80, 0), [{ t: NOW - 40_000, v: 90 }], NOW).firing).toBe(true);
  });
  it("supports < <= and =", () => {
    const mk = (op: "<" | "<=" | "=", value: number): RuleSpec => ({ condition: { kind: "threshold", op, value }, durationMinutes: 0 });
    expect(evaluateRule(mk("<", 10), series(1, () => 5), NOW).firing).toBe(true);
    expect(evaluateRule(mk("<=", 5), series(1, () => 5), NOW).firing).toBe(true);
    expect(evaluateRule(mk("=", 5), series(1, () => 5), NOW).firing).toBe(true);
    expect(evaluateRule(mk("<", 5), series(1, () => 5), NOW).firing).toBe(false);
  });
  it("is not judged on stale data", () => {
    const stale = series(10, () => 99).map((p) => ({ ...p, t: p.t - 10 * MIN }));
    const ev = evaluateRule(gt(80, 0), stale, NOW);
    expect(ev.firing).toBe(false);
    expect(ev.value).toBeNull();
  });
});

describe("no_data", () => {
  const rule: RuleSpec = { condition: { kind: "no_data", minutes: 5 }, durationMinutes: 0 };
  it("fires after N silent minutes", () => { expect(evaluateRule(rule, [{ t: NOW - 6 * MIN, v: 1 }], NOW).firing).toBe(true); });
  it("does not fire with a recent sample", () => { expect(evaluateRule(rule, [{ t: NOW - 2 * MIN, v: 1 }], NOW).firing).toBe(false); });
  it("does not fire for a server that never reported", () => { expect(evaluateRule(rule, [], NOW).firing).toBe(false); });
  it("honours an explicit lastPointMs beyond the loaded window", () => { expect(evaluateRule(rule, [], NOW, NOW - 30 * MIN).firing).toBe(true); });
});

describe("change vs previous window", () => {
  const rule = (direction: "increase" | "decrease" | "any", pct = 50): RuleSpec => ({ condition: { kind: "change", pct, direction, windowMinutes: 10 }, durationMinutes: 0 });
  const stepUp = series(20, (ago) => (ago < 10 ? 60 : 30)); // previous avg 30, current avg 60 => +100%
  it("fires on a rise of at least X%", () => { expect(evaluateRule(rule("increase"), stepUp, NOW).firing).toBe(true); });
  it("does not fire on a rise when watching for decreases", () => { expect(evaluateRule(rule("decrease"), stepUp, NOW).firing).toBe(false); });
  it("any direction catches a drop", () => { expect(evaluateRule(rule("any"), series(20, (ago) => (ago < 10 ? 10 : 40)), NOW).firing).toBe(true); });
  it("stays quiet under the threshold", () => { expect(evaluateRule(rule("increase", 150), stepUp, NOW).firing).toBe(false); });
  it("needs data in both windows", () => { expect(evaluateRule(rule("increase"), series(5, () => 99), NOW).firing).toBe(false); });
});

describe("replayRule", () => {
  it("returns contiguous would-have-fired windows with a peak", () => {
    const from = NOW - 60 * MIN;
    const pts = series(60, (ago) => (ago >= 20 && ago <= 40 ? 95 : 10));
    const w = replayRule(gt(90, 5), pts, from, NOW);
    expect(w).toHaveLength(1);
    expect(w[0].peak).toBe(95);
    expect(w[0].ongoing).toBe(false);
    expect(w[0].endMs).toBeLessThan(NOW - 14 * MIN);
  });
  it("marks a window that is still firing as ongoing", () => {
    const w = replayRule(gt(90, 0), series(30, (ago) => (ago < 10 ? 99 : 5)), NOW - 30 * MIN, NOW);
    expect(w).toHaveLength(1);
    expect(w[0].ongoing).toBe(true);
  });
});

describe("validateRuleInput", () => {
  const ok = { name: "High CPU", metric: "cpu", scope: { kind: "all" }, condition: { kind: "threshold", op: ">", value: 90 }, durationMinutes: 5, severity: "critical" };
  it("accepts a valid rule", () => { expect(validateRuleInput(ok).ok).toBe(true); });
  it("rejects bad metric, percent out of range, bad scope and missing name", () => {
    expect(validateRuleInput({ ...ok, metric: "gpu" }).ok).toBe(false);
    expect(validateRuleInput({ ...ok, condition: { kind: "threshold", op: ">", value: 140 } }).ok).toBe(false);
    expect(validateRuleInput({ ...ok, scope: { kind: "server", serverId: "nope" } }).ok).toBe(false);
    expect(validateRuleInput({ ...ok, name: " " }).ok).toBe(false);
  });
  it("accepts custom metrics and ignores duration for no_data", () => {
    const r = validateRuleInput({ ...ok, metric: "custom:queue.depth", condition: { kind: "no_data", minutes: 10 }, durationMinutes: 30 });
    expect(r.ok && r.value.durationMinutes).toBe(0);
  });
  it("describes conditions readably", () => {
    expect(describeCondition("cpu", gt(90, 5))).toBe("cpu > 90% for 5 min");
  });
});
