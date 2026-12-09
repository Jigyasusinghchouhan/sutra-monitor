import { describe, expect, it } from "vitest";
import { effectiveRetention, RETENTION_DEFAULTS, validateRetentionOverrides } from "../apps/worker/src/retention-config";
import { evaluatePosture } from "../apps/worker/src/ops-posture";

describe("retention policy", () => {
  it("defaults keep the long-standing values", () => {
    expect(RETENTION_DEFAULTS.rawResultsDays).toBe(3);
    expect(RETENTION_DEFAULTS.rollupDays).toBe(400);
    expect(RETENTION_DEFAULTS.auditLogDays).toBeGreaterThanOrEqual(400);
  });
  it("validates overrides: unknown keys, non-integers, out-of-range, audit below 400", () => {
    expect(validateRetentionOverrides({ rawResultsDays: 5 }).ok).toBe(true);
    expect(validateRetentionOverrides({ bogus: 5 }).ok).toBe(false);
    expect(validateRetentionOverrides({ rawResultsDays: 2.5 }).ok).toBe(false);
    expect(validateRetentionOverrides({ rawResultsDays: 0 }).ok).toBe(false);
    expect(validateRetentionOverrides({ auditLogDays: 399 }).ok).toBe(false);
    expect(validateRetentionOverrides("x").ok).toBe(false);
  });
  it("effective policy overlays valid values and ignores invalid stored ones", () => {
    expect(effectiveRetention({ rawResultsDays: 10, auditLogDays: 5, metricsDays: "x" }).rawResultsDays).toBe(10);
    expect(effectiveRetention({ auditLogDays: 5 }).auditLogDays).toBe(RETENTION_DEFAULTS.auditLogDays);
    expect(effectiveRetention(null)).toEqual(RETENTION_DEFAULTS);
  });
});

describe("ops posture alerts", () => {
  const active = (i: Parameters<typeof evaluatePosture>[0]) => evaluatePosture(i).filter((a) => a.active).map((a) => a.kind);
  it("production without dead-man URL / escrow raises both", () => {
    expect(active({ production: true, deadmanConfigured: false, escrowAcknowledged: false })).toEqual(["deadman_not_configured", "encryption_key_not_escrowed"]);
  });
  it("clears when configured and acknowledged", () => { expect(active({ production: true, deadmanConfigured: true, escrowAcknowledged: true })).toEqual([]); });
  it("non-production never raises alerts (local dev stays quiet)", () => { expect(active({ production: false, deadmanConfigured: false, escrowAcknowledged: false })).toEqual([]); });
});
