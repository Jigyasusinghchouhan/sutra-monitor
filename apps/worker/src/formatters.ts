// Pure alert formatters: everything that turns a Notification into the Teams Adaptive Card, the email (HTML + plain text)
// or the Power Automate payload. No I/O, no database, no secrets — moved verbatim out of notifications.ts so the web app's
// preview route (POST /api/notifications/preview) renders EXACTLY what the worker sends.
import { checkCategory, componentName, failureDetails, failureSummaryLine, issueLabel, type FailureDetails } from "./describe.js";
import type { Notification } from "./notifications.js";

export type { Notification };
type EventType = Notification["eventType"];

const appUrl = () => {
  const url = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  return /^https?:\/\//i.test(url) ? url : "";
};

/** Same palette as the dashboard's light-theme status colors (globals.css), so an alert looks
 * like it came from the same product whether you're reading it in Teams, email, or the app. */
export const EVENT_COLOR = { critical: "#c23b3b", warning: "#b5790f", good: "#1f9d5c" } as const;

export function eventTone(eventType: EventType, severity: string): keyof typeof EVENT_COLOR {
  if (eventType === "recovery") return "good";
  if (eventType === "escalation" || eventType === "delivery_failure") return "critical";
  return severity === "critical" ? "critical" : "warning";
}

export function eventLabel(eventType: EventType): string {
  if (eventType === "failure") return "Incident";
  if (eventType === "recovery") return "Recovery";
  if (eventType === "escalation") return "Escalated — unacknowledged";
  if (eventType === "delivery_failure") return "Notification delivery failed";
  return "Still open";
}

export function incidentUrl(incidentId: string): string {
  const base = appUrl();
  return base ? `${base}/incidents/${incidentId}` : "";
}

export function formatOpenedAt(openedAt: string): string {
  return `${new Date(openedAt).toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

const EVENT_STATUS: Record<EventType, string> = { failure: "Failing", recovery: "Recovered", reminder: "Still failing", escalation: "Failing — unacknowledged", delivery_failure: "Notification delivery failed" };

export type NotificationView = {
  server: string | null; hosting: "AWS" | "On-Prem" | null; issueType: string; component: string; status: string; detectedAt: string; resolvedAt: string | null;
  resolution: "Auto-resolved" | "Resolved manually" | null; details: string | null; failure: FailureDetails; note: string | null;
};

/** Everything an alert says about WHAT broke, from the incident, its check and the latest failing check result. */
export function notificationView(n: Notification): NotificationView {
  const config = n.config ?? {};
  const category = checkCategory(n.checkType, n.checkName, config, n.image);
  const failure = failureDetails(n.failureDetail);
  const recovery = n.eventType === "recovery";
  return {
    server: n.serverName, hosting: n.environment === "aws" ? "AWS" : n.environment === "on_prem" ? "On-Prem" : null,
    issueType: issueLabel(n.checkType, category), component: componentName(n.checkType, n.checkName, config), status: EVENT_STATUS[n.eventType],
    detectedAt: n.openedAt, resolvedAt: recovery ? n.resolvedAt : null,
    resolution: recovery ? (n.autoResolved ? "Auto-resolved" : "Resolved manually") : null,
    details: failureSummaryLine(failure) ?? (n.eventType === "delivery_failure" ? null : n.summary),
    failure,
    note: n.eventType === "failure" || n.eventType === "reminder" ? "Will auto-resolve when the check recovers." : null,
  };
}

/** The label/value rows shared by the Teams card, the email and the plain-text mail body. */
export function notificationFacts(n: Notification): Array<[string, string]> {
  const v = notificationView(n);
  const facts: Array<[string, string]> = [["Server", v.server ?? "Worker-run"]];
  if (v.hosting) facts.push(["Hosting", v.hosting]);
  facts.push(["Issue", v.issueType], ["Component", v.component], ["Status", v.status], ["Detected", formatOpenedAt(v.detectedAt)]);
  if (v.details) facts.push(["Details", v.details]);
  if (v.resolution) facts.push(["Resolution", v.resolution]);
  if (v.resolvedAt) facts.push(["Resolved", formatOpenedAt(v.resolvedAt)]);
  return facts;
}

/** Teams "Workflows" webhooks (the Power-Automate-backed replacement for the old Incoming Webhook
 * connector) forward the raw request body straight into the PostCardToConversation API, which
 * requires a full Adaptive Card object — a plain {text} body fails with "Property 'type' must be
 * 'AdaptiveCard'", even though the trigger itself still accepts it with a 202. */
export function teamsAdaptiveCard(notification: Notification) {
  const tone = eventTone(notification.eventType, notification.severity);
  const url = incidentUrl(notification.incidentId);
  const view = notificationView(notification);
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.4",
    body: [
      {
        type: "Container", style: tone === "good" ? "good" : tone === "critical" ? "attention" : "warning", bleed: true,
        items: [{ type: "TextBlock", text: `${eventLabel(notification.eventType)} · ${notification.severity.toUpperCase()}`, weight: "Bolder", size: "Small", spacing: "None" }],
      },
      { type: "TextBlock", text: `${view.issueType}: ${view.component}`, weight: "Bolder", size: "Medium", wrap: true, spacing: "Medium" },
      { type: "TextBlock", text: bodyText(notification), wrap: true, isSubtle: true, spacing: "Small" },
      { type: "FactSet", spacing: "Medium", facts: notificationFacts(notification).map(([title, value]) => ({ title, value })) },
      ...(view.failure.logExcerpt.length > 0 ? [{ type: "TextBlock", text: view.failure.logExcerpt.join("\n"), wrap: true, fontType: "Monospace", size: "Small", isSubtle: true, spacing: "Small" }] : []),
      ...(view.note ? [{ type: "TextBlock", text: view.note, wrap: true, isSubtle: true, size: "Small", spacing: "Small" }] : []),
    ],
    actions: url ? [{ type: "Action.OpenUrl", title: "View incident", url }] : [],
  };
}

/** Sent instead of N separate teamsAdaptiveCard messages when 2+ checks on the same server fail
 * in the same delivery pass — one host having a bad time shouldn't page the channel N times. */
const MAX_GROUPED_FACTS = 15;
export function teamsGroupedCard(notifications: Notification[], serverName: string | null) {
  const url = appUrl() ? `${appUrl()}/incidents` : "";
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.4",
    body: [
      {
        type: "Container", style: "attention", bleed: true,
        items: [{ type: "TextBlock", text: `INCIDENT · ${notifications.length} CHECKS FAILING`, weight: "Bolder", size: "Small", spacing: "None" }],
      },
      { type: "TextBlock", text: `${notifications.length} services failing on ${serverName ?? "this host"}${notificationView(notifications[0]).hosting ? ` (${notificationView(notifications[0]).hosting})` : ""}`, weight: "Bolder", size: "Medium", wrap: true, spacing: "Medium" },
      {
        type: "FactSet", spacing: "Medium",
        // Adaptive Cards have a ~28KB payload limit: cap the list rather than have Teams reject the whole card.
        facts: [
          ...notifications.slice(0, MAX_GROUPED_FACTS).map((n) => { const v = notificationView(n); return { title: v.component, value: `${v.issueType}${v.details ? ` — ${v.details}` : ""} (detected ${formatOpenedAt(v.detectedAt)})` }; }),
          ...(notifications.length > MAX_GROUPED_FACTS ? [{ title: "…", value: `and ${notifications.length - MAX_GROUPED_FACTS} more` }] : []),
        ],
      },
    ],
    actions: url ? [{ type: "Action.OpenUrl", title: "View incidents", url }] : [],
  };
}


const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function bodyText(notification: Notification): string {
  return notification.eventType === "delivery_failure" && notification.message ? notification.message : notification.summary;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Email (HTML + plain text). Table layout, inline styles, no images/fonts/scripts; one small <style> block only adds dark-mode
// and phone overrides (clients that strip it still get the full light layout).
// ---------------------------------------------------------------------------------------------------------------------------

/** Banner colours for the email (white text on each; contrast >= 4.5:1). Independent of EVENT_COLOR, which the Teams side may use. */
const EMAIL_BANNER: Record<string, { bg: string; word: string }> = {
  critical: { bg: "#c23b3b", word: "CRITICAL" },
  warning: { bg: "#a35f00", word: "WARNING" },
  recovery: { bg: "#1b7a4b", word: "RESOLVED" },
  reminder: { bg: "#2f5f9e", word: "REMINDER" },
  escalation: { bg: "#8a1c1c", word: "ESCALATED" },
  delivery_failure: { bg: "#5b5b70", word: "DELIVERY PROBLEM" },
};

function emailKind(n: Notification): string {
  return n.eventType === "failure" ? (n.severity === "critical" ? "critical" : "warning") : n.eventType;
}

/** The big headline: "Service down: nginx.service", "Recovered: nginx.service", ... */
export function emailHeadline(n: Notification): string {
  const v = notificationView(n);
  switch (n.eventType) {
    case "recovery": return `Recovered: ${v.component}`;
    case "reminder": return `Still failing: ${v.component}`;
    case "escalation": return `Escalated, unacknowledged: ${v.component}`;
    case "delivery_failure": return `Notification delivery failed: ${n.checkName}`;
    default: return `${v.issueType}: ${v.component}`;
  }
}

/** Email subject: "[CRITICAL] Service down: nginx.service on prod-api-01". (The Power Automate `subject` keeps using notificationSubject.) */
export function emailSubject(n: Notification): string {
  const tag = EMAIL_BANNER[emailKind(n)].word === "DELIVERY PROBLEM" ? "DELIVERY FAILED" : EMAIL_BANNER[emailKind(n)].word;
  const on = n.serverName ? ` on ${n.serverName}` : "";
  return `[${tag}] ${emailHeadline(n)}${on}`.replace(/\s+/g, " ").trim();
}

const SEVERITY_WHY: Record<string, string> = {
  critical: "The check is failing and needs prompt attention.",
  warning: "Degraded or at risk, not yet a confirmed outage.",
};

function severityText(n: Notification): { label: string; why: string } {
  const label = n.severity.charAt(0).toUpperCase() + n.severity.slice(1);
  if (n.eventType === "escalation") return { label, why: "Nobody acknowledged this incident in time." };
  if (n.eventType === "recovery") return { label, why: "The check is passing again." };
  if (n.eventType === "delivery_failure") return { label, why: "An alert could not be delivered to a notification channel." };
  return { label, why: SEVERITY_WHY[n.severity] ?? `Severity is ${n.severity}.` };
}

const SUGGESTED: Record<string, string> = {
  systemd_service: "Check the unit with systemctl status and journalctl -u on the server, then restart it from the dashboard if it is safe to do so.",
  systemd_timer: "Check the timer and its service unit with systemctl status and journalctl, and confirm the last run succeeded.",
  docker_container: "Check docker ps -a and docker logs for the container; restart it if it exited and look for out-of-memory or port conflicts.",
  pm2_process: "Check pm2 status and pm2 logs for the process; restart it and look for crash loops.",
  agent_heartbeat: "The agent stopped reporting. Check that the server is up and reachable, and that the monitoring agent service is running.",
  website: "Open the site and check the response from the server; verify the app, reverse proxy and DNS.",
  ssl: "Renew or replace the certificate and confirm the full chain is served.",
};

function suggestedAction(n: Notification): string | null {
  if (n.eventType === "recovery") return null;
  if (n.eventType === "delivery_failure") return "Check the notification channel settings (webhook or SMTP) in the dashboard.";
  const base = SUGGESTED[n.checkType] ?? "Open the incident to review the failing check and its recent results.";
  return n.eventType === "escalation" ? `Acknowledge the incident in the dashboard. ${base}` : base;
}

export function formatDuration(fromIso: string, toIso: string | null): string | null {
  const from = new Date(fromIso).getTime(), to = toIso ? new Date(toIso).getTime() : Date.now();
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
  const mins = Math.floor((to - from) / 60_000);
  if (mins < 1) return "under a minute";
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  return [d ? `${d}d` : "", h ? `${h}h` : "", m && d === 0 ? `${m}m` : ""].filter(Boolean).join(" ") || "under a minute";
}

const MAX_ERROR_CHARS = 600;
const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

type EmailModel = {
  kind: string; banner: string; headline: string; summary: string; preheader: string; rows: Array<[string, string]>;
  errorText: string | null; action: string | null; timeline: Array<[string, string]>; note: string | null;
  incident: string; serverUrl: string; instance: string;
};

function emailModel(n: Notification): EmailModel {
  const v = notificationView(n);
  const kind = emailKind(n);
  const sev = severityText(n);
  const base = appUrl();
  const duration = n.eventType === "failure" || n.eventType === "delivery_failure" ? null : formatDuration(n.openedAt, v.resolvedAt);
  const rows: Array<[string, string]> = [["Server", v.server ?? "Worker-run"]];
  if (v.hosting) rows.push(["Environment", v.hosting]);
  rows.push(["Check", `${v.component} (${v.issueType})`], ["Started", formatOpenedAt(v.detectedAt)]);
  if (v.resolvedAt) rows.push(["Resolved", `${formatOpenedAt(v.resolvedAt)}${v.resolution ? ` (${v.resolution.toLowerCase()})` : ""}`]);
  if (duration) rows.push([v.resolvedAt ? "Duration" : "Open for", duration]);
  rows.push(["Severity", `${sev.label}. ${sev.why}`]);
  if (v.details) rows.push(["Detail", truncate(v.details, 160)]);
  const errorParts = [v.failure.error, ...v.failure.logExcerpt].filter((x): x is string => Boolean(x));
  const errorText = errorParts.length > 0 ? truncate(errorParts.join("\n"), MAX_ERROR_CHARS) : null;
  const timeline: Array<[string, string]> = [[formatOpenedAt(v.detectedAt), "Incident detected"]];
  if (n.eventType === "reminder") timeline.push(["Now", "Still failing, reminder sent"]);
  if (n.eventType === "escalation") timeline.push(["Now", "Not acknowledged, escalated"]);
  if (v.resolvedAt) timeline.push([formatOpenedAt(v.resolvedAt), v.resolution ?? "Resolved"]);
  const summary = bodyText(n);
  const where = v.server ? ` on ${v.server}` : "";
  const word = EMAIL_BANNER[kind].word;
  return {
    kind, banner: `${word} · ${eventLabel(n.eventType)}`, headline: emailHeadline(n), summary,
    preheader: truncate(`${word}: ${v.component}${where}. ${summary}`, 140), rows, errorText, action: suggestedAction(n), timeline, note: v.note,
    incident: incidentUrl(n.incidentId), serverUrl: base && n.serverId ? `${base}/servers/${encodeURIComponent(n.serverId)}` : "",
    instance: base ? base.replace(/^https?:\/\//i, "") : "Sutra",
  };
}

const FONT = "'Segoe UI',-apple-system,BlinkMacSystemFont,Roboto,Helvetica,Arial,sans-serif";
const MONO = "Consolas,'SFMono-Regular',Menlo,'Courier New',monospace";

export function emailHtml(notification: Notification, subject: string): string {
  const m = emailModel(notification);
  const color = EMAIL_BANNER[m.kind].bg;
  const kv = m.rows.map(([k, val]) => `<tr><td class="kv-l" width="120" valign="top" style="padding:7px 12px 7px 0;font-size:13px;line-height:19px;color:#6b6a7c;font-family:${FONT};">${esc(k)}</td><td class="kv-v t-main" valign="top" style="padding:7px 0;font-size:14px;line-height:20px;color:#1e1b2e;font-weight:600;font-family:${FONT};word-break:break-word;">${esc(val)}</td></tr>`).join("\n");
  const error = m.errorText ? `<tr><td class="pad" style="padding:0 32px 20px;"><div class="t-sub" style="font-size:12px;line-height:16px;color:#6b6a7c;font-family:${FONT};padding-bottom:6px;text-transform:uppercase;letter-spacing:.05em;font-weight:600;">Last error</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="mono" bgcolor="#f4f4f8" style="background:#f4f4f8;border-left:3px solid ${color};padding:10px 12px;font-family:${MONO};font-size:12px;line-height:18px;color:#3b3850;white-space:pre-wrap;word-break:break-word;">${esc(m.errorText)}</td></tr></table></td></tr>` : "";
  const action = m.action ? `<tr><td class="pad" style="padding:0 32px 20px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="action" bgcolor="#f3ecf8" style="background:#f3ecf8;border-left:3px solid #9340A6;padding:12px 14px;font-family:${FONT};"><div class="action-h" style="font-size:12px;line-height:16px;font-weight:700;color:#6f2d82;text-transform:uppercase;letter-spacing:.05em;padding-bottom:4px;">Suggested action</div><div class="t-main" style="font-size:14px;line-height:21px;color:#2b2840;">${esc(m.action)}</div></td></tr></table></td></tr>` : "";
  const timeline = m.timeline.length > 1 ? `<tr><td class="pad" style="padding:0 32px 20px;"><div class="t-sub" style="font-size:12px;line-height:16px;color:#6b6a7c;font-family:${FONT};padding-bottom:6px;text-transform:uppercase;letter-spacing:.05em;font-weight:600;">Timeline</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${m.timeline.map(([t, what]) => `<tr><td class="kv-l tl" width="170" valign="top" style="padding:3px 12px 3px 0;font-size:13px;line-height:19px;color:#6b6a7c;font-family:${FONT};">${esc(t)}</td><td class="kv-v t-main" valign="top" style="padding:3px 0;font-size:13px;line-height:19px;color:#1e1b2e;font-family:${FONT};">${esc(what)}</td></tr>`).join("")}</table></td></tr>` : "";
  const note = m.note ? `<tr><td class="pad t-sub" style="padding:0 32px 20px;font-size:13px;line-height:19px;color:#6b6a7c;font-family:${FONT};">${esc(m.note)}</td></tr>` : "";
  const button = m.incident ? `<tr><td class="pad" style="padding:4px 32px 28px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#9340A6" style="background:#9340A6;border-radius:6px;mso-padding-alt:13px 28px;"><a href="${esc(m.incident)}" target="_blank" style="display:inline-block;padding:13px 28px;font-family:${FONT};font-size:15px;line-height:18px;font-weight:700;color:#ffffff;text-decoration:none;">Open incident</a></td>${m.serverUrl ? `<td class="btn2" style="padding-left:18px;font-family:${FONT};font-size:14px;line-height:18px;"><a class="lnk" href="${esc(m.serverUrl)}" target="_blank" style="color:#7a2f8d;text-decoration:underline;font-weight:600;">View server</a></td>` : ""}</tr></table></td></tr>` : "";
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(subject)}</title>
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (max-width: 620px) {
  .container { width: 100% !important; }
  .pad { padding-left: 18px !important; padding-right: 18px !important; }
  .kv-l, .kv-v { display: block !important; width: 100% !important; padding-right: 0 !important; }
  .kv-l { padding-bottom: 0 !important; padding-top: 9px !important; }
  .kv-v { padding-top: 1px !important; }
  .h1 { font-size: 22px !important; line-height: 28px !important; }
}
@media (prefers-color-scheme: dark) {
  body.page, table.page { background: #14131c !important; }
  .outer { background: #14131c !important; }
  .card { background: #1f1d2b !important; border-color: #34324a !important; }
  .t-main, .kv-v, .h1 { color: #f0eff7 !important; }
  .t-sub, .kv-l { color: #a9a7bd !important; }
  .mono { background: #151421 !important; color: #d8d6e8 !important; }
  .action { background: #2c2240 !important; }
  .action-h { color: #d9a9ea !important; }
  .lnk { color: #d9a9ea !important; }
  .rule { border-color: #34324a !important; }
}
</style>
</head>
<body class="page" style="margin:0;padding:0;background:#f1f1f6;">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${esc(m.preheader)}${"&nbsp;&zwnj;".repeat(40)}</div>
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f1f1f6" style="background:#f1f1f6;">
<tr><td class="outer" align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;">
<tr><td class="pad" bgcolor="${color}" style="background:${color};padding:12px 32px;font-family:${FONT};font-size:12px;line-height:16px;font-weight:700;letter-spacing:.08em;color:#ffffff;">${esc(m.banner)}</td></tr>
<tr><td class="card" bgcolor="#ffffff" style="background:#ffffff;border:1px solid #e3e3ec;border-top:0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td class="pad" style="padding:28px 32px 6px;"><div class="h1 t-main" style="font-family:${FONT};font-size:24px;line-height:30px;font-weight:700;color:#1e1b2e;word-break:break-word;">${esc(m.headline)}</div></td></tr>
<tr><td class="pad t-sub" style="padding:6px 32px 22px;font-family:${FONT};font-size:15px;line-height:22px;color:#4b4860;word-break:break-word;">${esc(m.summary)}</td></tr>
<tr><td class="pad" style="padding:0 32px 8px;"><div class="t-sub" style="font-size:12px;line-height:16px;color:#6b6a7c;font-family:${FONT};padding-bottom:4px;text-transform:uppercase;letter-spacing:.05em;font-weight:600;">What happened</div><table role="presentation" class="rule" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #e3e3ec;">
${kv}
</table></td></tr>
<tr><td style="height:12px;line-height:12px;font-size:0;">&nbsp;</td></tr>
${error}
${action}
${timeline}
${note}
${button}
</table>
</td></tr>
<tr><td class="pad t-sub" style="padding:16px 32px 0;font-family:${FONT};font-size:12px;line-height:18px;color:#8a889a;text-align:center;">Sent by Sutra &middot; ${esc(m.instance)}<br>Notification schedule and alert settings can be changed in the dashboard.</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
}

/** The subject line the Power Automate payload uses (email uses emailSubject). */
export function notificationSubject(notification: Notification): string {
  return `[${notification.severity}] ${eventLabel(notification.eventType)}: ${notification.checkName}`;
}

/** The plain-text email body (the `text` part next to emailHtml). */
export function emailText(notification: Notification, subject: string): string {
  const m = emailModel(notification);
  const out: string[] = [subject, "=".repeat(Math.min(60, Math.max(8, subject.length))), "", m.summary, "", "WHAT HAPPENED"];
  for (const [k, v] of m.rows) out.push(`${`${k}:`.padEnd(13)}${v}`);
  if (m.errorText) out.push("", "LAST ERROR", ...m.errorText.split("\n").map((l) => `  ${l}`));
  if (m.action) out.push("", "SUGGESTED ACTION", m.action);
  if (m.timeline.length > 1) out.push("", "TIMELINE", ...m.timeline.map(([t, w]) => `  ${t}  ${w}`));
  if (m.note) out.push("", m.note);
  if (m.incident) out.push("", `Open incident: ${m.incident}`);
  if (m.serverUrl) out.push(`View server:   ${m.serverUrl}`);
  out.push("", "--", `Sent by Sutra (${m.instance}). Notification schedule and alert settings can be changed in the dashboard.`);
  return out.join("\n");
}

/** The JSON body POSTed to the Power Automate HTTP trigger. */
export function powerAutomatePayload(notification: Notification, subject: string, occurredAt: string = new Date().toISOString()) {
  const view = notificationView(notification);
  return {
    eventType: notification.eventType, severity: notification.severity, checkName: notification.checkName, serverName: notification.serverName,
    summary: bodyText(notification), subject, incidentUrl: incidentUrl(notification.incidentId), occurredAt,
    hosting: view.hosting, issueType: view.issueType, component: view.component, status: view.status,
    detectedAt: notification.openedAt, resolvedAt: view.resolvedAt, resolution: view.resolution, autoResolved: notification.eventType === "recovery" ? notification.autoResolved : null,
    details: { text: view.details, state: view.failure.state, reason: view.failure.reason, error: view.failure.error, restarts: view.failure.restarts, logExcerpt: view.failure.logExcerpt },
    note: view.note,
  };
}
