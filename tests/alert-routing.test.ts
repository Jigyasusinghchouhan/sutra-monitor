import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { pagerDutyPayload, signWebhook, slackGroupedPayload, slackPayload, webhookPayload } from "../apps/worker/src/channels";
import { suppressedByMaintenance, type Notification } from "../apps/worker/src/notifications";
import { secretHint, validateChannelTargetShape, validateSteps } from "../src/lib/notification-channels";

const N = (over: Partial<Notification> = {}): Notification => ({
  id: "n1", channel: "slack", channelId: "c1", checkId: "chk1", eventType: "failure", attempts: 1, maxAttempts: 12, incidentStatus: "open", message: null,
  checkName: "nginx", checkType: "systemd_service", serverId: "srv1", serverName: "web-1", summary: "nginx failed", severity: "critical", incidentId: "inc1",
  openedAt: "2026-12-08T10:00:00.000Z", environment: "aws", config: { unit: "nginx.service" }, image: null, resolvedAt: null, autoResolved: false, failureDetail: null, ...over,
});

describe("payloads", () => {
  it("slack message carries the severity, text and an incident link block structure", () => {
    const p = slackPayload(N());
    expect(p.text).toContain("critical");
    expect(p.attachments[0].blocks[0].type).toBe("header");
  });
  it("slack grouped payload lists every check", () => {
    const p = slackGroupedPayload([N(), N({ id: "n2", checkName: "redis" })], "web-1");
    expect(p.text).toBe("2 checks failing on web-1");
  });
  it("pagerduty triggers on failure and resolves with the SAME dedup key on recovery", () => {
    const trig = pagerDutyPayload(N(), "R".repeat(32)) as { event_action: string; dedup_key: string; routing_key: string; payload?: { severity: string } };
    const res = pagerDutyPayload(N({ eventType: "recovery" }), "R".repeat(32)) as { event_action: string; dedup_key: string };
    expect(trig.event_action).toBe("trigger"); expect(trig.payload?.severity).toBe("critical");
    expect(res.event_action).toBe("resolve"); expect(res.dedup_key).toBe(trig.dedup_key);
  });
  it("webhook payload is plain JSON with the event and incident id", () => {
    expect(webhookPayload(N())).toMatchObject({ event: "failure", incidentId: "inc1", server: "web-1" });
  });
  it("signature is hmac-sha256 over '<timestamp>.<body>' so receivers can verify and reject replays", () => {
    const sig = signWebhook('{"a":1}', "s".repeat(20), 1700000000);
    expect(sig).toBe(`sha256=${createHmac("sha256", "s".repeat(20)).update('1700000000.{"a":1}').digest("hex")}`);
    expect(signWebhook('{"a":2}', "s".repeat(20), 1700000000)).not.toBe(sig);
  });
});

describe("maintenance suppression of queued notifications", () => {
  const server = [{ scope: "server" as const, serverId: "srv1", checkId: null }];
  const check = [{ scope: "check" as const, serverId: null, checkId: "chk1" }];
  it("silences failures, reminders and automatic escalations for the server / check", () => {
    for (const eventType of ["failure", "reminder", "escalation"] as const) {
      expect(suppressedByMaintenance(N({ eventType }), server)).toBe(true);
      expect(suppressedByMaintenance(N({ eventType }), check)).toBe(true);
    }
  });
  it("does not silence other servers/checks, recoveries, delivery failures or a manual escalation", () => {
    expect(suppressedByMaintenance(N({ serverId: "other", checkId: "other" }), [...server, ...check])).toBe(false);
    expect(suppressedByMaintenance(N({ eventType: "recovery" }), server)).toBe(false);
    expect(suppressedByMaintenance(N({ eventType: "delivery_failure" }), server)).toBe(false);
    expect(suppressedByMaintenance(N({ eventType: "escalation", message: "manual" }), server)).toBe(false);
    expect(suppressedByMaintenance(N(), [])).toBe(false);
  });
});

describe("channel validation and secrecy", () => {
  it("requires https webhook URLs and a plausible PagerDuty key", () => {
    expect(validateChannelTargetShape("slack", "https://hooks.slack.com/services/T/B/x")).toBeNull();
    expect(validateChannelTargetShape("slack", "http://hooks.slack.com/x")).not.toBeNull();
    expect(validateChannelTargetShape("webhook", "https://127.0.0.1/hook")).not.toBeNull();
    expect(validateChannelTargetShape("webhook", "")).not.toBeNull();
    expect(validateChannelTargetShape("pagerduty", "a".repeat(32))).toBeNull();
    expect(validateChannelTargetShape("pagerduty", "short")).not.toBeNull();
  });
  it("hints never contain the whole secret", () => {
    const url = "https://hooks.slack.com/services/T000/B000/SECRETSECRET1234";
    const hint = secretHint("slack", url)!;
    expect(hint).toBe("hooks.slack.com/…1234"); expect(hint).not.toContain("SECRETSECRET");
    expect(secretHint("pagerduty", "ABCDEFGHIJKLMNOPQRSTUVWX1234")).toBe("••••1234");
    expect(secretHint("slack", null)).toBeNull();
  });
});

describe("escalation policy steps", () => {
  const ch = "11111111-1111-4111-8111-111111111111";
  it("accepts ordered steps", () => {
    const r = validateSteps([{ delayMinutes: 0, channelId: ch }, { delayMinutes: "15", channelId: ch }]);
    expect(r.ok && r.steps.map((s) => s.delayMinutes)).toEqual([0, 15]);
  });
  it("rejects empty, decreasing, out-of-range and channel-less steps", () => {
    expect(validateSteps([]).ok).toBe(false);
    expect(validateSteps([{ delayMinutes: 10, channelId: ch }, { delayMinutes: 5, channelId: ch }]).ok).toBe(false);
    expect(validateSteps([{ delayMinutes: 1441, channelId: ch }]).ok).toBe(false);
    expect(validateSteps([{ delayMinutes: 1.5, channelId: ch }]).ok).toBe(false);
    expect(validateSteps([{ delayMinutes: 0, channelId: "nope" }]).ok).toBe(false);
  });
});

// ---- Google Chat + Email channels ----
import { channelEmailContent, escapeHtml, googleChatPayload, recipientsOf, testEmailContent } from "../apps/worker/src/channels";
import { normalizeTarget, validateChannelTargetShape as shape2, secretHint as hint2 } from "../src/lib/notification-channels";
import { parseRecipients, validateGoogleChatUrl, validateRecipients } from "../src/lib/notification-channel-kinds";

const CHAT = "https://chat.googleapis.com/v1/spaces/AAAA/messages?key=k&token=t0k3n";

describe("google chat", () => {
  it("payload has severity, server, check, summary and an incident link", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://sutra.example.com";
    const p = googleChatPayload(N({ summary: "disk <full> & bad" }));
    const card = p.cardsV2[0].card;
    expect(card.header.title).toContain("CRITICAL");
    expect(card.header.subtitle).toContain("nginx on web-1");
    const json = JSON.stringify(p);
    expect(json).toContain("disk &lt;full&gt; &amp; bad");
    expect(json).not.toContain("<full>");
    expect(json).toContain("https://sutra.example.com/incidents/inc1");
  });
  it("recovery says resolved", () => {
    const json = JSON.stringify(googleChatPayload(N({ eventType: "recovery", severity: "warning" })));
    expect(json).toContain("resolved");
  });
  it("URL allow-list: https and chat.googleapis.com only", () => {
    expect(validateGoogleChatUrl(CHAT)).toBeNull();
    expect(validateGoogleChatUrl("http://chat.googleapis.com/v1/spaces/A/messages?key=k")).toMatch(/https/);
    expect(validateGoogleChatUrl("https://evil.example.com/v1/spaces/A/messages")).toMatch(/chat\.googleapis\.com/);
    expect(validateGoogleChatUrl("https://chat.googleapis.com.evil.com/v1/spaces/A/messages")).toMatch(/chat\.googleapis\.com/);
    expect(validateGoogleChatUrl("https://u:p@chat.googleapis.com/v1/spaces/A/messages")).toMatch(/chat\.googleapis\.com/);
    expect(validateGoogleChatUrl("https://chat.googleapis.com/other")).toMatch(/look like/);
    expect(validateGoogleChatUrl("")).toMatch(/required/);
    expect(shape2("google_chat", "https://hooks.slack.com/x")).not.toBeNull();
  });
  it("hint never contains the key/token", () => {
    const h = hint2("google_chat", CHAT)!;
    expect(h).not.toContain("token=");
    expect(h.startsWith("chat.googleapis.com/")).toBe(true);
  });
});

describe("email channel", () => {
  it("validates, normalises and dedupes recipients", () => {
    const r = validateRecipients("A@x.com, a@x.com;\n b@y.org");
    expect(r).toEqual({ ok: true, recipients: ["a@x.com", "b@y.org"] });
    expect(normalizeTarget("email", "A@x.com, b@y.org")).toBe("a@x.com\nb@y.org");
    expect(recipientsOf("a@x.com\nb@y.org")).toEqual(["a@x.com", "b@y.org"]);
  });
  it("rejects empty, invalid and more than 20", () => {
    expect(validateRecipients("").ok).toBe(false);
    expect(validateRecipients("not-an-email").ok).toBe(false);
    expect(validateRecipients("a@b").ok).toBe(false);
    expect(validateRecipients(Array.from({ length: 21 }, (_, i) => `u${i}@x.com`).join(",")).ok).toBe(false);
    expect(validateRecipients(Array.from({ length: 20 }, (_, i) => `u${i}@x.com`).join(",")).ok).toBe(true);
    expect(shape2("email", "x@y.com")).toBeNull();
  });
  it("cannot smuggle headers via CR/LF", () => {
    expect(parseRecipients("a@x.com\r\nBcc: evil@x.com")).toEqual(["a@x.com", "bcc:", "evil@x.com"]);
    expect(validateRecipients("a@x.com\r\nBcc: evil@x.com").ok).toBe(false);
  });
  it("hint shows a count, not the full list", () => {
    expect(hint2("email", "a@x.com\nb@x.com\nc@x.com")).toBe("3 recipients: a@x.com, b@x.com, …");
  });
  it("html is escaped and text has no markup", () => {
    expect(escapeHtml(`<script>"a" & 'b'`)).toBe("&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;");
    const t = testEmailContent("sent by <b>x</b>@evil");
    expect(t.html).not.toContain("<b>x</b>");
    expect(t.html).toContain("&lt;b&gt;");
    const mail = channelEmailContent(N({ summary: "<img src=x onerror=1>", checkName: "<svg/onload=1>" }));
    expect(mail.html).not.toContain("<img src=x");
    expect(mail.html).not.toContain("<svg/onload");
    expect(mail.subject).toContain("CRITICAL");
  });
});
