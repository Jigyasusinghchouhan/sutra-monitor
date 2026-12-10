import { describe, expect, it, vi } from "vitest";
import {
  DNS_RECORD_TYPES, dnsMatchesExpected, dnsProbe, domainProbe, domainVerdict, effectiveIntervalSec, flattenDnsRecords, heartbeatVerdict,
  parseRdapExpiry, probeWithConfirmation, tcpProbe, type ProbeResult,
} from "../apps/worker/src/extra-probes";
import type { Check } from "../apps/worker/src/incidents";
import { DNS_RECORD_TYPES as WEB_DNS_TYPES, validateCheckConfig } from "../src/lib/check-validation";
import { parseReliability } from "../src/lib/check-reliability";
import { EMPTY_EXTRA_FORM, buildExtraCheckBody, heartbeatPingUrl } from "../src/lib/extra-check-form";

const check = (checkType: string, config: Record<string, unknown>, extra: Partial<Check> = {}) =>
  ({ id: "c1", checkType, name: "n", config, serverId: null, intervalSec: 60, failureThreshold: 2, recoveryThreshold: 2, severity: "critical", ...extra }) as Check;
const fail = (): ProbeResult => ({ status: "fail", detail: { error: "x" } });
const ok = (): ProbeResult => ({ status: "ok", detail: {} });

describe("domain (RDAP) expiry", () => {
  it("reads the expiration event", () => {
    const body = { events: [{ eventAction: "registration", eventDate: "2010-01-01T00:00:00Z" }, { eventAction: "expiration", eventDate: "2030-05-01T00:00:00Z" }] };
    expect(parseRdapExpiry(body)?.toISOString()).toBe("2030-05-01T00:00:00.000Z");
    expect(parseRdapExpiry({ events: [] })).toBeNull();
    expect(parseRdapExpiry(null)).toBeNull();
    expect(parseRdapExpiry({ events: [{ eventAction: "expiration", eventDate: "garbage" }] })).toBeNull();
  });
  it("fails inside the warning window and when expired", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(domainVerdict(new Date("2026-03-01T00:00:00Z"), 30, now)).toEqual({ status: "ok", daysRemaining: 59 });
    expect(domainVerdict(new Date("2026-01-20T00:00:00Z"), 30, now).status).toBe("fail");
    expect(domainVerdict(new Date("2025-12-01T00:00:00Z"), 30, now).daysRemaining).toBeLessThan(0);
  });
  it("is SSRF-guarded: internal names are refused before any request", async () => {
    const r = await domainProbe(check("domain", { domain: "intranet.localhost" }));
    expect(r.status).toBe("fail");
    expect(String(r.detail.error)).toMatch(/blocked/i);
  });
});

describe("DNS", () => {
  it("normalises answers and matches expectations", () => {
    expect(flattenDnsRecords("MX", [{ exchange: "Mail.Example.com.", priority: 10 }])).toEqual(["mail.example.com"]);
    expect(flattenDnsRecords("TXT", [["v=spf1 ", "include:x"]])).toEqual(["v=spf1 include:x"]);
    expect(dnsMatchesExpected("A", ["1.2.3.4"], undefined)).toBe(true);
    expect(dnsMatchesExpected("A", [], undefined)).toBe(false);
    expect(dnsMatchesExpected("CNAME", ["target.example.com"], "Target.Example.com.")).toBe(true);
    expect(dnsMatchesExpected("TXT", ["v=spf1 include:x"], "include:x")).toBe(true);
    expect(dnsMatchesExpected("A", ["1.2.3.4"], "5.6.7.8")).toBe(false);
  });
  it("probe: ok, mismatch and resolver errors", async () => {
    const mk = (impl: () => Promise<unknown>) => ({ resolve: impl }) as never;
    expect((await dnsProbe(check("dns", { hostname: "example.com", recordType: "A", expected: "1.2.3.4" }), mk(async () => ["1.2.3.4"]))).status).toBe("ok");
    const mismatch = await dnsProbe(check("dns", { hostname: "example.com", recordType: "A", expected: "9.9.9.9" }), mk(async () => ["1.2.3.4"]));
    expect(mismatch.status).toBe("fail");
    const err = await dnsProbe(check("dns", { hostname: "example.com" }), mk(async () => { throw Object.assign(new Error("x"), { code: "ENOTFOUND" }); }));
    expect(err).toMatchObject({ status: "fail", detail: { error: "DNS ENOTFOUND" } });
  });
  it("probe refuses internal host names without querying", async () => {
    const resolve = vi.fn();
    const r = await dnsProbe(check("dns", { hostname: "db.internal" }), { resolve } as never);
    expect(r.status).toBe("fail");
    expect(resolve).not.toHaveBeenCalled();
  });
  it("web and worker agree on record types", () => { expect([...WEB_DNS_TYPES]).toEqual([...DNS_RECORD_TYPES]); });
});

describe("TCP", () => {
  it("rejects loopback/private targets via the SSRF guard and bad ports", async () => {
    expect((await tcpProbe(check("tcp", { hostname: "127.0.0.1", port: 22 }))).detail.error).toMatch(/blocked/i);
    expect((await tcpProbe(check("tcp", { hostname: "169.254.169.254", port: 80 }))).detail.error).toMatch(/blocked/i);
    expect((await tcpProbe(check("tcp", { hostname: "example.com", port: 70000 }))).detail.error).toBe("Invalid port");
  });
});

describe("heartbeat", () => {
  it("is ok within period + grace, fails after, unknown before the first ping", () => {
    expect(heartbeatVerdict(3500, 3600, 60, true).status).toBe("ok");
    expect(heartbeatVerdict(3659, 3600, 60, true).status).toBe("ok");
    expect(heartbeatVerdict(3700, 3600, 60, true)).toEqual({ status: "fail", overdueSec: 40 });
    expect(heartbeatVerdict(100, 3600, 60, false).status).toBe("unknown");
    expect(heartbeatVerdict(4000, 3600, 60, false).status).toBe("fail");
  });
});

describe("false-alert reduction", () => {
  it("a re-probe that succeeds wins; the failure is not recorded", async () => {
    const probe = vi.fn().mockResolvedValueOnce(fail()).mockResolvedValueOnce(ok());
    const r = await probeWithConfirmation(probe, 2, 0, async () => undefined);
    expect(r.status).toBe("ok");
    expect(r.detail.confirmationRecovered).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  });
  it("records the failure only when every confirmation also fails", async () => {
    const probe = vi.fn().mockResolvedValue(fail());
    const r = await probeWithConfirmation(probe, 2, 0, async () => undefined);
    expect(r.status).toBe("fail");
    expect(r.detail.confirmedBy).toBe(3);
    expect(probe).toHaveBeenCalledTimes(3);
  });
  it("does nothing when disabled or the first probe passes", async () => {
    const probe = vi.fn().mockResolvedValue(fail());
    await probeWithConfirmation(probe, 0, 0, async () => undefined);
    expect(probe).toHaveBeenCalledTimes(1);
    const good = vi.fn().mockResolvedValue(ok());
    await probeWithConfirmation(good, 3, 0, async () => undefined);
    expect(good).toHaveBeenCalledTimes(1);
  });
  it("caps confirmations at 3 extra probes", async () => {
    const probe = vi.fn().mockResolvedValue(fail());
    await probeWithConfirmation(probe, 99, 0, async () => undefined);
    expect(probe).toHaveBeenCalledTimes(4);
  });
  it("retry interval applies only to a failing check with no incident yet", () => {
    const c = { checkType: "tcp", intervalSec: 300, retryIntervalSec: 20 };
    expect(effectiveIntervalSec(c, "fail", false)).toBe(20);
    expect(effectiveIntervalSec(c, "fail", true)).toBe(300);
    expect(effectiveIntervalSec(c, "ok", false)).toBe(300);
    expect(effectiveIntervalSec({ ...c, retryIntervalSec: null }, "fail", false)).toBe(300);
    expect(effectiveIntervalSec({ ...c, retryIntervalSec: 900 }, "fail", false)).toBe(300);
    expect(effectiveIntervalSec({ checkType: "heartbeat", intervalSec: 3600 }, "ok", false)).toBe(30);
  });
  it("parseReliability validates and only returns supplied fields", () => {
    expect(parseReliability({})).toEqual({ ok: true, values: {} });
    expect(parseReliability({ retryIntervalSec: 15, confirmations: 2, flapCooldownMinutes: null })).toEqual({ ok: true, values: { retryIntervalSec: 15, confirmations: 2, flapCooldownMinutes: null } });
    expect(parseReliability({ retryIntervalSec: "" })).toEqual({ ok: true, values: { retryIntervalSec: null } });
    for (const bad of [{ retryIntervalSec: 1 }, { retryIntervalSec: 99999 }, { confirmations: 4 }, { confirmations: -1 }, { confirmations: 1.5 }, { flapCooldownMinutes: 5000 }, { retryIntervalSec: "abc" }]) {
      expect(parseReliability(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("validateCheckConfig for the new types", () => {
  it("domain", async () => {
    expect(await validateCheckConfig("domain", { domain: "Example.COM." })).toEqual({ ok: true, config: { domain: "example.com", warnDays: 30 } });
    expect((await validateCheckConfig("domain", { domain: "not a domain" })).ok).toBe(false);
    expect((await validateCheckConfig("domain", { domain: "example.com", warnDays: 0 })).ok).toBe(false);
    expect((await validateCheckConfig("domain", { domain: "foo.internal" })).ok).toBe(false);
  });
  it("dns", async () => {
    expect(await validateCheckConfig("dns", { hostname: "example.com", recordType: "mx", expected: "mail.example.com" })).toEqual({ ok: true, config: { hostname: "example.com", recordType: "MX", expected: "mail.example.com" } });
    expect((await validateCheckConfig("dns", { hostname: "example.com", recordType: "SRV" })).ok).toBe(false);
    expect((await validateCheckConfig("dns", { hostname: "localhost" })).ok).toBe(false);
  });
  it("tcp blocks internal targets and bad ports", async () => {
    expect((await validateCheckConfig("tcp", { hostname: "127.0.0.1", port: 22 })).ok).toBe(false);
    expect((await validateCheckConfig("tcp", { hostname: "10.0.0.5", port: 22 })).ok).toBe(false);
    expect((await validateCheckConfig("tcp", { hostname: "93.184.216.34", port: 0 })).ok).toBe(false);
    expect(await validateCheckConfig("tcp", { hostname: "93.184.216.34", port: 443 })).toEqual({ ok: true, config: { hostname: "93.184.216.34", port: 443, timeoutMs: 10000 } });
  });
  it("heartbeat drops unknown keys and bounds the grace period", async () => {
    expect(await validateCheckConfig("heartbeat", { graceSec: 120, evil: 1 })).toEqual({ ok: true, config: { graceSec: 120 } });
    expect((await validateCheckConfig("heartbeat", { graceSec: -1 })).ok).toBe(false);
    expect(await validateCheckConfig("heartbeat", {})).toEqual({ ok: true, config: { graceSec: 60 } });
  });
  it("ssl accepts a bounded warnDays", async () => {
    expect((await validateCheckConfig("ssl", { hostname: "93.184.216.34", warnDays: 30 }))).toEqual({ ok: true, config: { hostname: "93.184.216.34", port: 443, warnDays: 30 } });
    expect((await validateCheckConfig("ssl", { hostname: "93.184.216.34", warnDays: 500 })).ok).toBe(false);
  });
});

describe("extra check form", () => {
  it("builds request bodies", () => {
    const tcp = buildExtraCheckBody({ ...EMPTY_EXTRA_FORM, type: "tcp", name: "db", hostname: "db.example.com", port: "5432", retryIntervalSec: "15", confirmations: "1" });
    expect(tcp.body).toMatchObject({ checkType: "tcp", config: { hostname: "db.example.com", port: 5432 }, retryIntervalSec: 15, confirmations: 1, flapCooldownMinutes: null, serverId: null });
    const hb = buildExtraCheckBody({ ...EMPTY_EXTRA_FORM, type: "heartbeat", name: "backup", periodMin: "1440", graceSec: "300", failureThreshold: "" });
    expect(hb.body).toMatchObject({ checkType: "heartbeat", intervalSec: 86400, failureThreshold: 1, config: { graceSec: 300 } });
    expect(buildExtraCheckBody({ ...EMPTY_EXTRA_FORM, type: "tcp", name: "" }).error).toBeTruthy();
    expect(buildExtraCheckBody({ ...EMPTY_EXTRA_FORM, type: "tcp", name: "x", hostname: "h" }).error).toMatch(/port/i);
  });
  it("builds the ping URL", () => { expect(heartbeatPingUrl("https://m.example.com/", "tok")).toBe("https://m.example.com/api/heartbeat/tok"); });
});

describe("network presets", () => {
  it("builds a ping and an SNMP check per preset", async () => {
    const { buildNetworkPresetBodies, NETWORK_PRESETS } = await import("../src/lib/extra-check-form");
    for (const p of NETWORK_PRESETS) {
      const r = buildNetworkPresetBodies(p, " 10.0.0.1 ");
      expect(r.bodies).toHaveLength(2);
      expect(r.bodies![0]).toMatchObject({ checkType: "ping", config: { hostname: "10.0.0.1" } });
      expect(r.bodies![1]).toMatchObject({ checkType: "snmp", config: { hostname: "10.0.0.1", port: 161 } });
    }
    expect((buildNetworkPresetBodies("printer", "p").bodies![1] as { config: { oid: string } }).config.oid).toBe("1.3.6.1.2.1.43.10.2.1.4.1.1");
    expect((buildNetworkPresetBodies("ups", "u").bodies![1] as { config: { oid: string } }).config.oid).toBe("1.3.6.1.2.1.33.1.2.1.0");
    expect(buildNetworkPresetBodies("router", "  ").error).toBeTruthy();
  });
});
