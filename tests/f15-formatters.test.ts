import { describe, expect, it } from "vitest";
import * as formatters from "../apps/worker/src/formatters";
import * as notifications from "../apps/worker/src/notifications";
import { buildF15Preview } from "../src/lib/features/f15-sample";
import { F15_CHANNELS, F15_EVENT_TYPES } from "../src/lib/features/f15-types";

const {
  bodyText, emailHtml, emailText, incidentUrl, notificationFacts, notificationSubject, notificationView,
  powerAutomatePayload, teamsAdaptiveCard, teamsGroupedCard, emailHeadline, emailSubject,
} = formatters;
type Notification = formatters.Notification;
const EMAIL_WORD = { failure: "CRITICAL", recovery: "RESOLVED", reminder: "REMINDER", escalation: "ESCALATED" } as const;
const HEADLINE = { failure: "Service down: nginx.service", recovery: "Recovered: nginx.service", reminder: "Still failing: nginx.service", escalation: "Escalated, unacknowledged: nginx.service" } as const;

function make(overrides: Partial<Notification> = {}): Notification {
  return {
    id: "n1", channel: "teams", eventType: "failure", attempts: 1, maxAttempts: 5, incidentStatus: "open", message: null,
    checkName: "nginx.service", checkType: "systemd_service", serverId: "s1", serverName: "Prod <web> 1", summary: "nginx.service is not active",
    severity: "critical", incidentId: "11111111-1111-1111-1111-111111111111", openedAt: "2026-01-02T03:04:05.000Z",
    environment: "aws", config: { unit: "nginx.service" }, image: null, resolvedAt: null, autoResolved: false,
    failureDetail: { state: "failed", reason: "exit-code 1", restarts: 4, recentLogs: ["starting", "FATAL: bind failed", "password=hunter2 token: abc123"] },
    ...overrides,
  };
}

const factsOf = (card: any): Record<string, string> =>
  Object.fromEntries((card.body.find((b: any) => b.type === "FactSet")?.facts ?? []).map((f: any) => [f.title, f.value]));
const headerText = (card: any): string => card.body[0]?.items?.[0]?.text ?? "";

const EXPECT: Record<"failure" | "recovery" | "reminder" | "escalation", { label: string; status: string; style: string; note: boolean }> = {
  failure: { label: "Incident", status: "Failing", style: "attention", note: true },
  recovery: { label: "Recovery", status: "Recovered", style: "good", note: false },
  reminder: { label: "Still open", status: "Still failing", style: "attention", note: true },
  escalation: { label: "Escalated — unacknowledged", status: "Failing — unacknowledged", style: "attention", note: false },
};

describe("F15 formatters (moved verbatim from notifications.ts)", () => {
  it("notifications.ts still exports the formatters it exported before, as the very same functions", () => {
    expect(notifications.emailHtml).toBe(formatters.emailHtml);
    expect(notifications.notificationView).toBe(formatters.notificationView);
    expect(notifications.notificationFacts).toBe(formatters.notificationFacts);
    expect(typeof notifications.processNotifications).toBe("function");
  });

  for (const eventType of ["failure", "recovery", "reminder", "escalation"] as const) {
    describe(eventType, () => {
      const n = make(eventType === "recovery"
        ? { eventType, incidentStatus: "resolved", resolvedAt: "2026-01-02T04:00:00.000Z", autoResolved: true }
        : { eventType });
      const exp = EXPECT[eventType];

      it("Teams Adaptive Card: header, title, facts, log excerpt (redacted), note, actions", () => {
        const card = teamsAdaptiveCard(n);
        expect(card.type).toBe("AdaptiveCard");
        expect(card.version).toBe("1.4");
        expect(card.$schema).toBe("http://adaptivecards.io/schemas/adaptive-card.json");
        expect(card.body[0]).toMatchObject({ type: "Container", style: exp.style, bleed: true });
        expect(headerText(card)).toBe(`${exp.label} · CRITICAL`);
        expect(card.body[1]).toMatchObject({ type: "TextBlock", text: "Service down: nginx.service", weight: "Bolder" });
        const facts = factsOf(card);
        expect(facts).toMatchObject({ Server: "Prod <web> 1", Hosting: "AWS", Issue: "Service down", Component: "nginx.service", Status: exp.status, Detected: "2026-01-02 03:04:05 UTC" });
        expect(facts.Details).toBe("exit-code 1 · state: failed · 4 restarts");
        if (eventType === "recovery") expect(facts).toMatchObject({ Resolution: "Auto-resolved", Resolved: "2026-01-02 04:00:00 UTC" });
        else { expect(facts.Resolution).toBeUndefined(); expect(facts.Resolved).toBeUndefined(); }
        const text = JSON.stringify(card);
        expect(text).toContain("FATAL: bind failed");
        expect(text).not.toMatch(/hunter2|abc123/);
        expect(text).toContain("[redacted]");
        expect(text.includes("Will auto-resolve when the check recovers.")).toBe(exp.note);
        expect(card.actions).toHaveLength(incidentUrl(n.incidentId) ? 1 : 0);
      });

      it("email HTML: coloured banner with the event word, escaped values, key/value block, error box, note", () => {
        const subject = emailSubject(n);
        const html = emailHtml(n, subject);
        expect(html).toContain(`${EMAIL_WORD[eventType]} · ${exp.label}`);
        expect(html).toContain("Prod &lt;web&gt; 1");
        expect(html).not.toContain("Prod <web> 1");
        expect(html).toContain(">Server</td>");
        expect(html).toContain("FATAL: bind failed");
        expect(html).not.toMatch(/hunter2/);
        expect(html.includes("Will auto-resolve when the check recovers.")).toBe(exp.note);
        expect(html).toContain(emailHeadline(n));
      });

      it("email plain text + subject", () => {
        const subject = emailSubject(n);
        expect(subject).toBe(`[${EMAIL_WORD[eventType]}] ${HEADLINE[eventType]} on Prod <web> 1`);
        expect(notificationSubject(n)).toBe(`[critical] ${exp.label}: nginx.service`); // Power Automate subject unchanged
        const text = emailText(n, subject);
        expect(text.startsWith(`${subject}\n`)).toBe(true);
        expect(text).toContain(bodyText(n));
        expect(text).toContain("Server:      Prod <web> 1");
        expect(text).toContain("FATAL: bind failed");
        expect(text).not.toMatch(/hunter2/);
        expect(text.includes("Will auto-resolve when the check recovers.")).toBe(exp.note);
        expect(text.includes("Open incident:")).toBe(Boolean(incidentUrl(n.incidentId)));
      });

      it("Power Automate payload: every field the flow receives", () => {
        const subject = notificationSubject(n);
        const payload = powerAutomatePayload(n, subject, "2026-01-02T05:00:00.000Z");
        expect(Object.keys(payload).sort()).toEqual([
          "autoResolved", "checkName", "component", "details", "detectedAt", "eventType", "hosting", "incidentUrl", "issueType", "note",
          "occurredAt", "resolution", "resolvedAt", "serverName", "severity", "status", "subject", "summary",
        ]);
        expect(payload).toMatchObject({
          eventType, severity: "critical", checkName: "nginx.service", serverName: "Prod <web> 1", summary: "nginx.service is not active", subject,
          occurredAt: "2026-01-02T05:00:00.000Z", hosting: "AWS", issueType: "Service down", component: "nginx.service", status: exp.status,
          detectedAt: n.openedAt, incidentUrl: incidentUrl(n.incidentId),
          details: { text: "exit-code 1 · state: failed · 4 restarts", state: "failed", reason: "exit-code 1", error: null, restarts: 4 },
          note: exp.note ? "Will auto-resolve when the check recovers." : null,
        });
        expect(payload.details.logExcerpt).toContain("FATAL: bind failed");
        expect(JSON.stringify(payload)).not.toMatch(/hunter2/);
        if (eventType === "recovery") expect(payload).toMatchObject({ resolution: "Auto-resolved", autoResolved: true, resolvedAt: n.resolvedAt });
        else expect(payload).toMatchObject({ resolution: null, autoResolved: null, resolvedAt: null });
      });
    });
  }

  it("warning severity: failure/reminder use the warning tone; escalation stays critical; recovery stays good", () => {
    expect(teamsAdaptiveCard(make({ severity: "warning" })).body[0]).toMatchObject({ style: "warning" });
    expect(teamsAdaptiveCard(make({ severity: "warning", eventType: "reminder" })).body[0]).toMatchObject({ style: "warning" });
    expect(teamsAdaptiveCard(make({ severity: "warning", eventType: "escalation" })).body[0]).toMatchObject({ style: "attention" });
    expect(teamsAdaptiveCard(make({ severity: "warning", eventType: "recovery", resolvedAt: "2026-01-02T04:00:00.000Z" })).body[0]).toMatchObject({ style: "good" });
  });

  it("delivery_failure: body text is the message, no Details fallback to the summary", () => {
    const n = make({ eventType: "delivery_failure", message: "Teams returned 500", failureDetail: null });
    expect(bodyText(n)).toBe("Teams returned 500");
    expect(notificationView(n).details).toBeNull();
    expect(notificationFacts(n).find(([k]) => k === "Status")?.[1]).toBe("Notification delivery failed");
  });

  it("grouped Teams card: one card for several failing checks on one host, capped at 15 facts", () => {
    const many = Array.from({ length: 17 }, (_, i) => make({ id: `n${i}`, checkName: `svc${i}.service`, config: { unit: `svc${i}.service` } }));
    const card = teamsGroupedCard(many, "Prod <web> 1");
    expect(card.type).toBe("AdaptiveCard");
    expect(JSON.stringify(card.body[0])).toContain("INCIDENT · 17 CHECKS FAILING");
    expect(card.body[1]).toMatchObject({ text: "17 services failing on Prod <web> 1 (AWS)" });
    const facts = (card.body[2] as any).facts as Array<{ title: string; value: string }>;
    expect(facts).toHaveLength(16);
    expect(facts[15]).toEqual({ title: "…", value: "and 2 more" });
  });
});

describe("F15 preview builder (sample incident, same formatters)", () => {
  const now = new Date("2026-03-04T10:00:00.000Z");
  for (const channel of F15_CHANNELS) {
    for (const eventType of F15_EVENT_TYPES) {
      it(`${channel} / ${eventType}`, () => {
        const p = buildF15Preview(channel, eventType, now);
        expect(p.sample).toBe(true);
        expect(p.channel).toBe(channel);
        expect(p.eventType).toBe(channel === "escalation" ? "escalation" : eventType);
        const all = JSON.stringify(p);
        expect(all).toContain("SAMPLE");
        if (channel === "email") {
          expect(Object.keys(p).sort()).toEqual(["channel", "eventType", "html", "sample", "subject", "text"]);
          expect(p.html).toContain("web-01 (SAMPLE)");
          expect(p.text?.startsWith(p.subject ?? "\u0000")).toBe(true);
        } else if (channel === "power_automate") {
          expect(Object.keys(p).sort()).toEqual(["channel", "eventType", "json", "sample", "subject"]);
          expect(p.json).toMatchObject({ eventType, serverName: "web-01 (SAMPLE)", occurredAt: now.toISOString(), subject: p.subject });
        } else {
          expect(Object.keys(p).sort()).toEqual(["channel", "eventType", "sample", "teamsCard"]);
          expect(p.teamsCard?.type).toBe("AdaptiveCard");
          expect(JSON.stringify(p.teamsCard)).toContain(channel === "escalation" ? "Escalated — unacknowledged" : EXPECT[eventType].label);
        }
      });
    }
  }
});
