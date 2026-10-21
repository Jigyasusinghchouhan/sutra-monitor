import { describe, expect, it } from "vitest";
import { ATTENTION_LINKS, attentionText, deriveAttention, safeCount } from "@/lib/features/f01-attention";

const healthy = {
  servers: { total: 5, healthy: 5, unhealthy: 0, unknown: 0, aws: 3, onPrem: 2 },
  agents: { total: 5, connected: 5, stale: 0, offline: 0 },
  incidents: { open: 0, critical: 0, autoResolvedToday: 2, resolvedToday: 1 },
  checks: { total: 40, passing: 38, failing: 0, disabled: 2 },
};

describe("F01 deriveAttention", () => {
  it("is hidden when everything is fine", () => {
    const s = deriveAttention(healthy);
    expect(s.visible).toBe(false);
    expect(s.parts).toEqual([]);
    expect(s.total).toBe(0);
  });

  it("is hidden before data arrives (null / undefined / empty)", () => {
    expect(deriveAttention(null).visible).toBe(false);
    expect(deriveAttention(undefined).visible).toBe(false);
    expect(deriveAttention({}).visible).toBe(false);
  });

  it("ignores counts that are not about problems (unknown servers, stale agents, disabled checks)", () => {
    const s = deriveAttention({ ...healthy, servers: { ...healthy.servers, unknown: 3 }, agents: { ...healthy.agents, stale: 2 }, checks: { ...healthy.checks, disabled: 9 } });
    expect(s.visible).toBe(false);
  });

  it("shows every part in order with links, labels and tones", () => {
    const s = deriveAttention({
      servers: { ...healthy.servers, unhealthy: 2 },
      incidents: { ...healthy.incidents, open: 3, critical: 1 },
      agents: { ...healthy.agents, offline: 1 },
      checks: { ...healthy.checks, failing: 4 },
    });
    expect(s.visible).toBe(true);
    expect(s.tone).toBe("critical");
    expect(s.total).toBe(10);
    expect(s.parts.map((p) => p.key)).toEqual(["servers", "incidents", "agents", "checks"]);
    expect(s.parts.map((p) => p.href)).toEqual([ATTENTION_LINKS.servers, ATTENTION_LINKS.incidents, ATTENTION_LINKS.agents, ATTENTION_LINKS.checks]);
    expect(attentionText(s)).toBe("2 servers unhealthy · 3 open incidents (1 critical) · 1 agent offline · 4 failing checks");
  });

  it("shows only the parts with N > 0", () => {
    const s = deriveAttention({ ...healthy, checks: { ...healthy.checks, failing: 1 } });
    expect(s.parts.map((p) => p.key)).toEqual(["checks"]);
    expect(attentionText(s)).toBe("1 failing check");
  });

  it("uses warning tone for non-critical incidents only, critical as soon as one is critical", () => {
    const warn = deriveAttention({ ...healthy, incidents: { ...healthy.incidents, open: 2, critical: 0 } });
    expect(warn.tone).toBe("warning");
    expect(warn.parts[0].detail).toBeUndefined();
    expect(attentionText(warn)).toBe("2 open incidents");
    const crit = deriveAttention({ ...healthy, incidents: { ...healthy.incidents, open: 1, critical: 1 } });
    expect(crit.tone).toBe("critical");
    expect(attentionText(crit)).toBe("1 open incident (1 critical)");
  });

  it("clamps critical to open and survives junk values", () => {
    const s = deriveAttention({ incidents: { open: 1, critical: 5 }, servers: { unhealthy: Number.NaN }, agents: { offline: -3 }, checks: { failing: "2" as unknown as number } });
    expect(attentionText(s)).toBe("1 open incident (1 critical) · 2 failing checks");
  });

  it("safeCount", () => {
    expect([safeCount(3), safeCount(2.7), safeCount("4"), safeCount(""), safeCount(null), safeCount(-1), safeCount(Infinity)]).toEqual([3, 2, 4, 0, 0, 0, 0]);
  });
});
