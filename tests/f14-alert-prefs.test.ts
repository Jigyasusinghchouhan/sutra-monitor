import { describe, expect, it } from "vitest";
import {
  formatTimeOfDay, isQuietAt, isValidEmail, isValidTimeZone, localMinutes, maskWebhookUrl, matchesSubscription, parseTimeOfDay, quietHoldUntil,
  type SubscriptionRule,
} from "../apps/worker/src/subscription-rules";
import { parsePreferences, toPreferencesDto } from "../src/lib/features/f14-alert-prefs";

const SERVER_A = "11111111-1111-4111-8111-111111111111";
const SERVER_B = "22222222-2222-4222-8222-222222222222";
const rule = (over: Partial<SubscriptionRule> = {}): SubscriptionRule => ({
  paused: false, eventTypes: ["failure", "recovery", "escalation"], minSeverity: "warning", serverScope: "all", serverIds: [], ...over,
});

describe("F14 matchesSubscription", () => {
  it("matches when not paused, event selected, severity >= minimum and server in scope", () => {
    expect(matchesSubscription(rule(), { eventType: "failure", severity: "critical", serverId: SERVER_A })).toBe(true);
    expect(matchesSubscription(rule(), { eventType: "recovery", severity: "warning", serverId: null })).toBe(true);
  });
  it("paused never matches", () => {
    expect(matchesSubscription(rule({ paused: true }), { eventType: "failure", severity: "critical", serverId: SERVER_A })).toBe(false);
  });
  it("event type must be selected; reminders and delivery failures are never personal", () => {
    expect(matchesSubscription(rule({ eventTypes: ["failure"] }), { eventType: "recovery", severity: "critical", serverId: SERVER_A })).toBe(false);
    expect(matchesSubscription(rule(), { eventType: "reminder", severity: "critical", serverId: SERVER_A })).toBe(false);
    expect(matchesSubscription(rule(), { eventType: "delivery_failure", severity: "critical", serverId: SERVER_A })).toBe(false);
  });
  it("severity ranking info < warning < critical", () => {
    expect(matchesSubscription(rule({ minSeverity: "critical" }), { eventType: "failure", severity: "warning", serverId: null })).toBe(false);
    expect(matchesSubscription(rule({ minSeverity: "critical" }), { eventType: "failure", severity: "critical", serverId: null })).toBe(true);
    expect(matchesSubscription(rule({ minSeverity: "warning" }), { eventType: "failure", severity: "info", serverId: null })).toBe(false);
    expect(matchesSubscription(rule({ minSeverity: "info" }), { eventType: "failure", severity: "info", serverId: null })).toBe(true);
    expect(matchesSubscription(rule(), { eventType: "failure", severity: "bogus", serverId: null })).toBe(false);
  });
  it("selected scope: only listed servers; server-less checks (websites) are out of scope", () => {
    const r = rule({ serverScope: "selected", serverIds: [SERVER_A] });
    expect(matchesSubscription(r, { eventType: "failure", severity: "critical", serverId: SERVER_A })).toBe(true);
    expect(matchesSubscription(r, { eventType: "failure", severity: "critical", serverId: SERVER_B })).toBe(false);
    expect(matchesSubscription(r, { eventType: "failure", severity: "critical", serverId: null })).toBe(false);
  });
});

describe("F14 time-of-day helpers", () => {
  it("parses HH:MM and Postgres TIME text", () => {
    expect(parseTimeOfDay("22:00")).toBe(1320);
    expect(parseTimeOfDay("07:30:00")).toBe(450);
    expect(parseTimeOfDay("24:00")).toBeNull();
    expect(parseTimeOfDay("7:00")).toBeNull();
    expect(parseTimeOfDay(null)).toBeNull();
    expect(formatTimeOfDay("06:05:00")).toBe("06:05");
  });
  it("validates time zones and computes local minutes", () => {
    expect(isValidTimeZone("Asia/Kolkata")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    // 2026-01-15T00:00Z = 05:30 in Kolkata (UTC+5:30), 19:00 the previous day in New York (UTC-5, winter)
    const t = new Date("2026-01-15T00:00:00Z");
    expect(localMinutes(t, "UTC")).toBe(0);
    expect(localMinutes(t, "Asia/Kolkata")).toBe(5 * 60 + 30);
    expect(localMinutes(t, "America/New_York")).toBe(19 * 60);
    expect(localMinutes(t, "Not/AZone")).toBe(0); // invalid -> UTC, never throws
  });
});

describe("F14 quiet hours", () => {
  const sameDay = { quietStart: "09:00", quietEnd: "17:00", timezone: "UTC" };
  const overnight = { quietStart: "22:00", quietEnd: "07:00", timezone: "UTC" };

  it("same-day window is half-open [start, end)", () => {
    expect(isQuietAt(new Date("2026-03-10T08:59:00Z"), sameDay)).toBe(false);
    expect(isQuietAt(new Date("2026-03-10T09:00:00Z"), sameDay)).toBe(true);
    expect(isQuietAt(new Date("2026-03-10T16:59:59Z"), sameDay)).toBe(true);
    expect(isQuietAt(new Date("2026-03-10T17:00:00Z"), sameDay)).toBe(false);
  });

  it("window crossing midnight: quiet late evening AND early morning, not in the daytime", () => {
    expect(isQuietAt(new Date("2026-03-10T21:59:00Z"), overnight)).toBe(false);
    expect(isQuietAt(new Date("2026-03-10T22:00:00Z"), overnight)).toBe(true);
    expect(isQuietAt(new Date("2026-03-10T23:59:00Z"), overnight)).toBe(true);
    expect(isQuietAt(new Date("2026-03-11T00:00:00Z"), overnight)).toBe(true);
    expect(isQuietAt(new Date("2026-03-11T06:59:00Z"), overnight)).toBe(true);
    expect(isQuietAt(new Date("2026-03-11T07:00:00Z"), overnight)).toBe(false);
    expect(isQuietAt(new Date("2026-03-11T12:00:00Z"), overnight)).toBe(false);
  });

  it("no quiet hours when unset or start == end", () => {
    expect(isQuietAt(new Date("2026-03-10T23:00:00Z"), { quietStart: null, quietEnd: null, timezone: "UTC" })).toBe(false);
    expect(isQuietAt(new Date("2026-03-10T23:00:00Z"), { quietStart: "22:00", quietEnd: "22:00", timezone: "UTC" })).toBe(false);
    expect(quietHoldUntil(new Date("2026-03-10T12:00:00Z"), overnight)).toBeNull();
  });

  it("hold until = end of the window, across midnight", () => {
    expect(quietHoldUntil(new Date("2026-03-10T23:15:30Z"), overnight)?.toISOString()).toBe("2026-03-11T07:00:00.000Z");
    expect(quietHoldUntil(new Date("2026-03-11T03:00:00Z"), overnight)?.toISOString()).toBe("2026-03-11T07:00:00.000Z");
    expect(quietHoldUntil(new Date("2026-03-10T10:20:00Z"), sameDay)?.toISOString()).toBe("2026-03-10T17:00:00.000Z");
  });

  it("is evaluated in the subscriber's time zone", () => {
    // 22:00-07:00 in Asia/Kolkata (UTC+5:30) = 16:30Z-01:30Z
    const kolkata = { quietStart: "22:00", quietEnd: "07:00", timezone: "Asia/Kolkata" };
    expect(isQuietAt(new Date("2026-03-10T16:29:00Z"), kolkata)).toBe(false);
    expect(isQuietAt(new Date("2026-03-10T16:30:00Z"), kolkata)).toBe(true);
    expect(isQuietAt(new Date("2026-03-11T01:29:00Z"), kolkata)).toBe(true);
    expect(isQuietAt(new Date("2026-03-11T01:30:00Z"), kolkata)).toBe(false);
    expect(quietHoldUntil(new Date("2026-03-10T20:00:00Z"), kolkata)?.toISOString()).toBe("2026-03-11T01:30:00.000Z");
    // The same instant is NOT quiet for a UTC subscriber with the same wall-clock window
    expect(isQuietAt(new Date("2026-03-10T16:30:00Z"), { ...kolkata, timezone: "UTC" })).toBe(false);
    // New York in winter (UTC-5): 22:00 local = 03:00Z next day
    const ny = { quietStart: "22:00", quietEnd: "07:00", timezone: "America/New_York" };
    expect(isQuietAt(new Date("2026-01-15T03:00:00Z"), ny)).toBe(true);
    expect(quietHoldUntil(new Date("2026-01-15T03:00:00Z"), ny)?.toISOString()).toBe("2026-01-15T12:00:00.000Z");
  });
});

describe("F14 preference validation", () => {
  const valid = { personalEmail: "me@example.com", serverScope: "all", serverIds: [], minSeverity: "critical", eventTypes: ["failure"], quietStart: "22:00", quietEnd: "07:00", timezone: "Europe/London", paused: false };

  it("accepts a valid body and normalises it", () => {
    const r = parsePreferences({ ...valid, eventTypes: ["recovery", "failure", "failure"] });
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.value.eventTypes).toEqual(["failure", "recovery"]); expect(r.value.webhookUrl).toBeNull(); expect(r.value.personalEmail).toBe("me@example.com"); }
  });
  it("blank email means no email", () => {
    const r = parsePreferences({ ...valid, personalEmail: "  " });
    expect(r.ok && r.value.personalEmail).toBeNull();
  });
  it("rejects bad email, bad severity, unknown event, half quiet hours, equal quiet hours, bad zone", () => {
    for (const bad of [
      { personalEmail: "not-an-email" }, { personalEmail: "a@b.com, c@d.com" }, { personalEmail: "Name <a@b.com>" },
      { minSeverity: "urgent" }, { eventTypes: ["reminder"] }, { quietEnd: null }, { quietStart: "22:00", quietEnd: "22:00" },
      { quietStart: "25:00" }, { timezone: "Mars/Olympus" }, { serverScope: "some" }, { serverScope: "selected", serverIds: [] },
      { serverScope: "selected", serverIds: ["not-a-uuid"] }, { paused: "yes" },
    ]) {
      expect(parsePreferences({ ...valid, ...bad }).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(parsePreferences(null).ok).toBe(false);
  });
  it("webhook: https only and SSRF-validated (no private/loopback/metadata targets)", () => {
    const prev = process.env.MONITOR_ALLOW_PRIVATE_TARGETS;
    delete process.env.MONITOR_ALLOW_PRIVATE_TARGETS;
    try {
      expect(parsePreferences({ ...valid, webhook: "http://example.com/hook" }).ok).toBe(false);
      expect(parsePreferences({ ...valid, webhook: "https://169.254.169.254/latest" }).ok).toBe(false);
      expect(parsePreferences({ ...valid, webhook: "https://127.0.0.1/x" }).ok).toBe(false);
      expect(parsePreferences({ ...valid, webhook: "https://localhost/x" }).ok).toBe(false);
      expect(parsePreferences({ ...valid, webhook: "https://user:pw@example.com/x" }).ok).toBe(false);
      expect(parsePreferences({ ...valid, webhook: "https://example.com/x", clearWebhook: true }).ok).toBe(false);
      const ok = parsePreferences({ ...valid, webhook: "https://prod-01.westeurope.logic.azure.com/workflows/abc?sig=SECRET" });
      expect(ok.ok && ok.value.webhookUrl).toMatch(/^https:\/\/prod-01\.westeurope\.logic\.azure\.com\//);
    } finally {
      if (prev === undefined) delete process.env.MONITOR_ALLOW_PRIVATE_TARGETS; else process.env.MONITOR_ALLOW_PRIVATE_TARGETS = prev;
    }
  });
  it("the masked hint never contains the path or query (where the signature lives)", () => {
    const hint = maskWebhookUrl("https://prod-01.westeurope.logic.azure.com/workflows/abc/triggers/manual?sig=SECRETSIGab12");
    expect(hint).toBe("https://prod-01.westeurope.logic.azure.com/…ab12");
    expect(hint).not.toMatch(/SECRET|workflows|sig=/);
  });
  it("email validator", () => {
    expect(isValidEmail("ops.team+alerts@example.co.uk")).toBe(true);
    expect(isValidEmail("x@y")).toBe(false);
  });
  it("DTO defaults when nothing is saved, and never exposes a hint without a webhook", () => {
    const d = toPreferencesDto(undefined);
    expect(d).toMatchObject({ hasWebhook: false, serverScope: "all", minSeverity: "warning", eventTypes: ["failure", "recovery", "escalation"], paused: false, updatedAt: null });
    expect(toPreferencesDto({ hasWebhook: false, webhookHint: "x", serverScope: "all", serverIds: [], minSeverity: "info", eventTypes: [], timezone: "UTC", paused: false, updatedAt: new Date().toISOString() }).webhookHint).toBeNull();
  });
});
