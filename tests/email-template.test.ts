import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emailHtml, emailHeadline, emailSubject, emailText, formatDuration, incidentUrl, type Notification } from "../apps/worker/src/formatters";

function make(overrides: Partial<Notification> = {}): Notification {
  return {
    id: "n1", channel: "smtp", eventType: "failure", attempts: 1, maxAttempts: 5, incidentStatus: "open", message: null,
    checkName: "nginx.service", checkType: "systemd_service", serverId: "srv-1", serverName: "prod-api-01", summary: "nginx.service is not active",
    severity: "critical", incidentId: "11111111-1111-1111-1111-111111111111", openedAt: "2026-01-02T03:04:05.000Z",
    environment: "aws", config: { unit: "nginx.service" }, image: null, resolvedAt: null, autoResolved: false,
    failureDetail: { state: "failed", reason: "exit-code 1", restarts: 4, recentLogs: ["starting", "FATAL: bind failed", "password=hunter2"] },
    ...overrides,
  };
}
const rec = (o: Partial<Notification> = {}) => make({ eventType: "recovery", incidentStatus: "resolved", resolvedAt: "2026-01-02T04:10:00.000Z", autoResolved: true, ...o });

beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://monitor.example.test/"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("email template", () => {
  const cases: Array<[string, Notification, string, string]> = [
    ["failure critical", make(), "[CRITICAL] Service down: nginx.service on prod-api-01", "#c23b3b"],
    ["failure warning", make({ severity: "warning" }), "[WARNING] Service down: nginx.service on prod-api-01", "#a35f00"],
    ["recovery", rec(), "[RESOLVED] Recovered: nginx.service on prod-api-01", "#1b7a4b"],
    ["reminder", make({ eventType: "reminder" }), "[REMINDER] Still failing: nginx.service on prod-api-01", "#2f5f9e"],
    ["escalation", make({ eventType: "escalation" }), "[ESCALATED] Escalated, unacknowledged: nginx.service on prod-api-01", "#8a1c1c"],
    ["delivery_failure", make({ eventType: "delivery_failure", message: "Teams returned 500", failureDetail: null }), "[DELIVERY FAILED] Notification delivery failed: nginx.service on prod-api-01", "#5b5b70"],
  ];
  for (const [name, n, subject, color] of cases) {
    it(`${name}: subject, banner colour, structure`, () => {
      expect(emailSubject(n)).toBe(subject);
      const html = emailHtml(n, subject);
      expect(html).toContain(`bgcolor="${color}"`);
      expect(html).toContain('<meta name="color-scheme" content="light dark">');
      expect(html).toContain("prefers-color-scheme: dark");
      expect(html).toContain('<html lang="en"');
      expect(html).toContain("What happened");
      expect(html).toContain(emailHeadline(n));
      expect(html).toContain("Open incident");
      expect(html).toContain("View server");
      expect(html).toContain("Sent by Sutra");
      expect(html).toContain("changed in the dashboard");
      expect(html).toContain("display:none"); // preheader
      expect(html).not.toMatch(/<script|<img|<link|javascript:|@import|url\(/i);
      expect(html).not.toMatch(/hunter2/);
      expect(emailText(n, subject)).not.toMatch(/hunter2/);
    });
  }

  it("only links to the app's own incident and server pages; no other external resources", () => {
    const html = emailHtml(make(), "s");
    const urls = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    expect(urls.sort()).toEqual([incidentUrl(make().incidentId), "https://monitor.example.test/servers/srv-1"].sort());
    expect(html.match(/https?:\/\/[^"'\s<)]+/g)?.every((u) => u.startsWith("https://monitor.example.test/") || u.startsWith("http://www.w3.org/1999/xhtml") || u === "https://monitor.example.test")).toBe(true);
  });

  it("omits buttons gracefully without an app URL or without a server", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    const html = emailHtml(make(), "s");
    expect(html).not.toContain("Open incident");
    expect(html).not.toContain("<a ");
    expect(emailText(make(), "s")).not.toContain("Open incident:");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://monitor.example.test");
    const noServer = emailHtml(make({ serverId: null, serverName: null }), "s");
    expect(noServer).toContain("Open incident");
    expect(noServer).not.toContain("View server");
    expect(emailSubject(make({ serverId: null, serverName: null }))).toBe("[CRITICAL] Service down: nginx.service");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "javascript:alert(1)");
    expect(emailHtml(make(), "s")).not.toContain("<a ");
  });

  it("escapes hostile names, errors and logs everywhere (html, subject use in title, text stays literal)", () => {
    const evil = `<script>alert(1)</script>"'&<img src=x onerror=1>`;
    const n = make({
      checkName: evil, serverName: evil, summary: evil, config: { unit: evil }, serverId: `a"><b>`,
      failureDetail: { state: evil, reason: evil, error: evil, recentLogs: [evil] },
    });
    const html = emailHtml(n, emailSubject(n));
    expect(html).not.toMatch(/<script|<img|<b>/);
    expect(html).not.toContain(`onerror=1>`);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;&lt;img");
    expect(html).toContain("<title>[CRITICAL] Service down: &lt;script&gt;");
    const attrs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(attrs.every((a) => !/["<>]/.test(a))).toBe(true);
  });

  it("truncates a very long error to ~600 chars inside the monospace box", () => {
    const logs = ["a", "b", "c", "d", "e"].map((c) => c.repeat(200));
    const n = make({ failureDetail: { state: null, recentLogs: logs } });
    const html = emailHtml(n, "s");
    expect(html).toContain("Last error");
    const box = html.match(/class="mono"[^>]*>([^<]*)</)?.[1] ?? "";
    expect(box.length).toBeLessThanOrEqual(600);
    expect(box.length).toBeGreaterThan(500);
    expect(box.endsWith("…")).toBe(true);
    expect(html).not.toContain("e".repeat(200));
  });

  it("missing optional fields (no server, no detail, no image, no config, unknown check type) still render", () => {
    const n = make({ serverId: null, serverName: null, environment: null, failureDetail: null, config: null, image: null, checkType: "mystery", summary: "" });
    const html = emailHtml(n, emailSubject(n));
    expect(html).toContain("</html>");
    expect(html).toContain("Worker-run");
    expect(html).not.toContain("Last error");
    expect(html).toContain("Suggested action"); // generic fallback
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("null");
    expect(emailText(n, "s")).not.toMatch(/undefined|null/);
  });

  it("recovery has no suggested action but has resolution, duration and timeline", () => {
    const html = emailHtml(rec(), "s");
    expect(html).not.toContain("Suggested action");
    expect(html).toContain("1h 5m");
    expect(html).toContain("Timeline");
    expect(html).toContain("Auto-resolved");
  });

  it("plain text carries the key facts", () => {
    const n = make();
    const text = emailText(n, emailSubject(n));
    for (const needle of ["[CRITICAL] Service down: nginx.service on prod-api-01", "prod-api-01", "AWS", "nginx.service (Service down)", "2026-01-02 03:04:05 UTC", "Critical", "exit-code 1", "FATAL: bind failed", "SUGGESTED ACTION", "Open incident: https://monitor.example.test/incidents/", "View server:   https://monitor.example.test/servers/srv-1", "Sent by Sutra"]) {
      expect(text).toContain(needle);
    }
  });

  it("preheader summarises the alert", () => {
    const html = emailHtml(make(), "s");
    expect(html).toMatch(/mso-hide:all;">CRITICAL: nginx\.service on prod-api-01\. nginx\.service is not active/);
  });

  it("formatDuration", () => {
    expect(formatDuration("2026-01-01T00:00:00Z", "2026-01-01T00:00:30Z")).toBe("under a minute");
    expect(formatDuration("2026-01-01T00:00:00Z", "2026-01-01T02:05:00Z")).toBe("2h 5m");
    expect(formatDuration("2026-01-01T00:00:00Z", "2026-01-03T05:00:00Z")).toBe("2d 5h");
    expect(formatDuration("garbage", null)).toBeNull();
  });
});
