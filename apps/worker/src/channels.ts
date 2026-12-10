// Extra notification channels (Slack, Microsoft Teams webhook, PagerDuty, generic signed webhook, Google Chat, Email) and the queueing that feeds them:
// per-channel fan-out of new incidents, escalation-policy steps and recovery notices. Delivery reuses the leased state machine of
// notifications.ts; every outbound call goes through safeFetch (SSRF guard). Secrets are decrypted only here, at send time.
import { createHmac } from "node:crypto";
import nodemailer from "nodemailer";
import type { PoolClient } from "pg";
import { validateResolvedTarget, validateTargetHost } from "./net-guard.js";
import { decryptSecret } from "./secrets.js";
import { safeFetch } from "./safe-fetch.js";
import { bodyText, emailHtml, emailSubject, emailText, eventLabel, incidentUrl, notificationFacts, notificationView, teamsAdaptiveCard, teamsGroupedCard, EVENT_COLOR, eventTone } from "./formatters.js";
import type { Notification } from "./notifications.js";
import { deliverWebPush } from "./web-push-delivery.js";

export const CHANNEL_KINDS = ["slack", "teams_webhook", "pagerduty", "webhook", "google_chat", "email", "web_push"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export const isChannelKind = (value: string): value is ChannelKind => (CHANNEL_KINDS as readonly string[]).includes(value);

export type ChannelRow = { id: string; kind: ChannelKind; name: string; target: string; signingSecret: string | null; enabled: boolean };

export const PAGERDUTY_EVENTS_URL = "https://events.pagerduty.com/v2/enqueue";
/** Operator override (PagerDuty EU service region or a test double); the SSRF guard applies either way. */
const pagerDutyUrl = () => process.env.MONITOR_PAGERDUTY_EVENTS_URL || PAGERDUTY_EVENTS_URL;
const SEND_TIMEOUT_MS = 10_000;

export async function loadChannels(client: PoolClient, ids: string[]): Promise<Map<string, ChannelRow>> {
  if (ids.length === 0) return new Map();
  const r = await client.query(
    `SELECT id, kind, name, target_ciphertext, signing_secret_ciphertext, enabled FROM notification_channels WHERE id = ANY($1::uuid[])`, [ids]);
  const out = new Map<string, ChannelRow>();
  for (const row of r.rows) {
    try {
      out.set(row.id, { id: row.id, kind: row.kind, name: row.name, target: decryptSecret(row.target_ciphertext) ?? "", signingSecret: decryptSecret(row.signing_secret_ciphertext), enabled: row.enabled });
    } catch (error) {
      // An undecryptable secret (wrong key) must be visible, not silently treated as "not configured".
      console.error(JSON.stringify({ event: "notification_channel_decrypt_failed", channelId: row.id, error: error instanceof Error ? error.message : String(error) }));
    }
  }
  return out;
}

// ---------- payloads (pure) ----------

const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function slackPayload(n: Notification) {
  const view = notificationView(n);
  const url = incidentUrl(n.incidentId);
  const facts = notificationFacts(n).map(([k, v]) => `*${slackEscape(k)}:* ${slackEscape(v)}`).join("\n");
  return {
    text: `${eventLabel(n.eventType)} (${n.severity}): ${view.issueType} - ${view.component}`,
    attachments: [{
      color: EVENT_COLOR[eventTone(n.eventType, n.severity)],
      blocks: [
        { type: "header", text: { type: "plain_text", text: `${eventLabel(n.eventType)} - ${n.severity.toUpperCase()}`.slice(0, 150) } },
        { type: "section", text: { type: "mrkdwn", text: slackEscape(bodyText(n)).slice(0, 2900) } },
        { type: "section", text: { type: "mrkdwn", text: facts.slice(0, 2900) } },
        ...(url ? [{ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "View incident" }, url }] }] : []),
      ],
    }],
  };
}

export function slackGroupedPayload(ns: Notification[], serverName: string | null) {
  const lines = ns.slice(0, 15).map((n) => { const v = notificationView(n); return `- *${slackEscape(v.component)}*: ${slackEscape(v.issueType)}${v.details ? ` - ${slackEscape(v.details)}` : ""}`; });
  if (ns.length > 15) lines.push(`...and ${ns.length - 15} more`);
  return {
    text: `${ns.length} checks failing on ${serverName ?? "this host"}`,
    attachments: [{ color: EVENT_COLOR.critical, blocks: [
      { type: "header", text: { type: "plain_text", text: `INCIDENT - ${ns.length} checks failing on ${serverName ?? "this host"}`.slice(0, 150) } },
      { type: "section", text: { type: "mrkdwn", text: lines.join("\n").slice(0, 2900) } },
    ] }],
  };
}


// ---------- Google Chat (incoming webhook, cardsV2) ----------

/** Google Chat text widgets accept a small HTML subset, so every interpolated value is HTML-escaped. */
const chatEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function googleChatPayload(n: Notification) {
  const view = notificationView(n);
  const url = incidentUrl(n.incidentId);
  const resolved = n.eventType === "recovery";
  const title = `${resolved ? "\u2705 " : n.severity === "critical" ? "\ud83d\udd34 " : "\ud83d\udfe0 "}${eventLabel(n.eventType)} - ${n.severity.toUpperCase()}`.slice(0, 150);
  const widgets: unknown[] = [
    { textParagraph: { text: chatEscape(bodyText(n)).slice(0, 3000) } },
    { textParagraph: { text: notificationFacts(n).map(([k, v]) => `<b>${chatEscape(k)}:</b> ${chatEscape(v)}`).join("<br>").slice(0, 3000) } },
  ];
  if (resolved) widgets.push({ textParagraph: { text: "<b>This incident has recovered and is resolved.</b>" } });
  if (url) widgets.push({ buttonList: { buttons: [{ text: "View incident", onClick: { openLink: { url } } }] } });
  return {
    text: `${eventLabel(n.eventType)} (${n.severity}): ${view.issueType} - ${view.component}${n.serverName ? ` on ${n.serverName}` : ""}${url ? ` ${url}` : ""}`,
    cardsV2: [{ cardId: `sutra-${n.incidentId}`, card: { header: { title, subtitle: `${n.checkName}${n.serverName ? ` on ${n.serverName}` : ""}`.slice(0, 200) }, sections: [{ widgets }] } }],
  };
}

// ---------- Email channel ----------

/** Recipients are stored (encrypted) one per line. */
export const recipientsOf = (target: string): string[] => target.split(/[\s,;]+/).map((r) => r.trim()).filter(Boolean);

export const escapeHtml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export type SmtpConfig = { host: string | null; port: number; secure: boolean; user: string | null; password: string | null; from: string | null };

/** Reads the app's built-in SMTP settings (Settings > Notifications), same source as the built-in email notifier. Not CONTACT_SMTP_URL. */
export async function loadSmtpConfig(q: { query: (sql: string) => Promise<{ rows: Array<Record<string, any>> }> }): Promise<SmtpConfig> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const result = await q.query("SELECT smtp_host_ciphertext, smtp_port, smtp_secure, smtp_user_ciphertext, smtp_password_ciphertext, smtp_from FROM notification_settings WHERE id = true");
  const row = result.rows[0];
  return {
    host: row ? decryptSecret(row.smtp_host_ciphertext) : process.env.MONITOR_SMTP_HOST ?? null,
    port: row?.smtp_port ?? Number(process.env.MONITOR_SMTP_PORT ?? 587),
    secure: row?.smtp_secure ?? process.env.MONITOR_SMTP_SECURE === "true",
    user: row ? decryptSecret(row.smtp_user_ciphertext) : process.env.MONITOR_SMTP_USER ?? null,
    password: row ? decryptSecret(row.smtp_password_ciphertext) : process.env.MONITOR_SMTP_PASSWORD ?? null,
    from: row?.smtp_from ?? process.env.MONITOR_SMTP_FROM ?? null,
  };
}

export const SMTP_NOT_CONFIGURED = "Email is not configured: set the SMTP host and From address under Settings > Notifications first.";

export function testEmailContent(text: string): { subject: string; text: string; html: string } {
  return {
    subject: "[TEST] Sutra notification channel test",
    text: `${text}\n\n--\nSent by Sutra.`,
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:480px"><h2 style="margin:0 0 8px">Sutra test notification</h2><p style="color:#4B4860">${escapeHtml(text)}</p></div>`,
  };
}

export async function sendEmail(smtp: SmtpConfig | undefined, recipients: string[], mail: { subject: string; text: string; html: string }) {
  if (!smtp || !smtp.host || !smtp.from) throw new Error(SMTP_NOT_CONFIGURED);
  if (recipients.length === 0) throw new Error("Email channel has no recipients");
  const hostCheck = validateTargetHost(smtp.host);
  if (!hostCheck.ok) throw new Error(hostCheck.error);
  const resolved = await validateResolvedTarget(smtp.host);
  if (!resolved.ok) throw new Error(resolved.error);
  const mailer = nodemailer.createTransport({
    host: smtp.host, port: smtp.port, secure: smtp.secure,
    auth: smtp.user ? { user: smtp.user, pass: smtp.password ?? undefined } : undefined,
    connectionTimeout: SEND_TIMEOUT_MS, greetingTimeout: SEND_TIMEOUT_MS, socketTimeout: 20_000,
  });
  try {
    const info = await mailer.sendMail({ from: smtp.from, to: recipients, subject: mail.subject, text: mail.text, html: mail.html });
    const rejected = (info.rejected ?? []).length;
    if (rejected >= recipients.length) throw new Error("SMTP server rejected every recipient");
    if (rejected > 0) throw new Error(`SMTP server rejected ${rejected} of ${recipients.length} recipients`);
  } finally { mailer.close(); }
}

export function channelEmailContent(n: Notification) {
  const subject = emailSubject(n);
  return { subject, text: emailText(n, subject), html: emailHtml(n, subject) };
}

const PD_SEVERITY: Record<string, "critical" | "warning" | "info"> = { critical: "critical", warning: "warning", info: "info" };

/** PagerDuty Events API v2. dedup_key = incident id, so the recovery resolves the same PagerDuty incident. */
export function pagerDutyPayload(n: Notification, routingKey: string) {
  const view = notificationView(n);
  const resolve = n.eventType === "recovery";
  const base = { routing_key: routingKey, dedup_key: `sutra-incident-${n.incidentId}`, event_action: resolve ? "resolve" : "trigger" };
  if (resolve) return base;
  return {
    ...base,
    payload: {
      summary: `${eventLabel(n.eventType)}: ${view.issueType} - ${view.component}${n.serverName ? ` on ${n.serverName}` : ""}`.slice(0, 1024),
      source: n.serverName ?? "sutra-monitor",
      severity: PD_SEVERITY[n.severity] ?? "error",
      component: view.component, group: n.serverName ?? undefined, class: view.issueType,
      custom_details: { summary: bodyText(n), facts: Object.fromEntries(notificationFacts(n)), event: n.eventType },
    },
    links: incidentUrl(n.incidentId) ? [{ href: incidentUrl(n.incidentId), text: "View incident" }] : [],
  };
}

export function webhookPayload(n: Notification, occurredAt: string = new Date().toISOString()) {
  const view = notificationView(n);
  return {
    event: n.eventType, severity: n.severity, incidentId: n.incidentId, incidentUrl: incidentUrl(n.incidentId) || null, check: n.checkName, server: n.serverName,
    summary: bodyText(n), issueType: view.issueType, component: view.component, status: view.status, detectedAt: n.openedAt, resolvedAt: view.resolvedAt, occurredAt,
  };
}

/** `X-Sutra-Signature: sha256=<hex hmac of "<timestamp>.<body>">`, with `X-Sutra-Timestamp` (unix seconds) so receivers can reject replays. */
export function signWebhook(body: string, secret: string, timestamp: number): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

// ---------- delivery ----------

async function post(url: string, body: unknown, label: string, extraHeaders: Record<string, string> = {}, rawBody?: string) {
  if (!/^https:\/\//i.test(url) && process.env.MONITOR_ALLOW_PRIVATE_TARGETS !== "true") throw new Error(`${label} URL must be https://`);
  const response = await safeFetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...extraHeaders }, body: rawBody ?? JSON.stringify(body), followRedirects: false, timeoutMs: SEND_TIMEOUT_MS });
  if (response.status < 200 || response.status >= 300) throw new Error(`${label} returned ${response.status}`);
}

export async function deliverToChannel(n: Notification, channel: ChannelRow, smtp?: SmtpConfig, client?: Pick<PoolClient, "query">) {
  if (!channel.target) throw new Error(`${channel.name}: target is not configured`);
  switch (channel.kind) {
    case "web_push": if (!client) throw new Error("web push needs a database client"); return deliverWebPush(client, n);
    case "google_chat": return post(channel.target, googleChatPayload(n), "Google Chat");
    case "email": return sendEmail(smtp, recipientsOf(channel.target), channelEmailContent(n));
    case "slack": return post(channel.target, slackPayload(n), "Slack");
    case "teams_webhook": return post(channel.target, teamsAdaptiveCard(n), "Teams");
    case "pagerduty": return post(pagerDutyUrl(), pagerDutyPayload(n, channel.target), "PagerDuty");
    case "webhook": {
      const body = JSON.stringify(webhookPayload(n));
      const headers: Record<string, string> = {};
      if (channel.signingSecret) { const ts = Math.floor(Date.now() / 1000); headers["X-Sutra-Timestamp"] = String(ts); headers["X-Sutra-Signature"] = signWebhook(body, channel.signingSecret, ts); }
      return post(channel.target, null, "Webhook", headers, body);
    }
  }
}

export async function deliverGroupedToChannel(ns: Notification[], serverName: string | null, channel: ChannelRow) {
  if (channel.kind === "slack") return post(channel.target, slackGroupedPayload(ns, serverName), "Slack");
  if (channel.kind === "teams_webhook") return post(channel.target, teamsGroupedCard(ns, serverName), "Teams");
  throw new Error(`${channel.kind} channels are not grouped`);
}

/** Channels whose messages are batched per server when several checks fail together. */
export const isGroupableKind = (kind: string) => kind === "slack" || kind === "teams_webhook";

/** Sends a test message and returns when it was accepted (used by the API's test route). */
export async function sendChannelTest(channel: ChannelRow, sentBy: string, smtp?: SmtpConfig, client?: Pick<PoolClient, "query">) {
  const when = new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const text = `Sutra test notification - sent by ${sentBy} at ${when}. If you can read this, the channel works.`;
  switch (channel.kind) {
    case "web_push": {
      if (!client) throw new Error("web push needs a database client");
      const { deliverPushToAll } = await import("./web-push-delivery.js");
      await deliverPushToAll(client, { title: "Sutra test notification", body: text, url: "/", tag: "sutra-test" });
      return;
    }
    case "google_chat": return post(channel.target, { text }, "Google Chat");
    case "email": return sendEmail(smtp, recipientsOf(channel.target), testEmailContent(text));
    case "slack": return post(channel.target, { text }, "Slack");
    case "teams_webhook": return post(channel.target, { type: "AdaptiveCard", $schema: "http://adaptivecards.io/schemas/adaptive-card.json", version: "1.4", body: [{ type: "TextBlock", text, wrap: true }] }, "Teams");
    case "pagerduty": return post(pagerDutyUrl(), { routing_key: channel.target, event_action: "trigger", dedup_key: `sutra-test-${Date.now()}`, payload: { summary: text, source: "sutra-monitor", severity: "info" } }, "PagerDuty");
    case "webhook": {
      const body = JSON.stringify({ event: "test", message: text, occurredAt: new Date().toISOString() });
      const headers: Record<string, string> = {};
      if (channel.signingSecret) { const ts = Math.floor(Date.now() / 1000); headers["X-Sutra-Timestamp"] = String(ts); headers["X-Sutra-Signature"] = signWebhook(body, channel.signingSecret, ts); }
      return post(channel.target, null, "Webhook", headers, body);
    }
  }
}

// ---------- queueing ----------

/**
 * Queues notification rows for the extra channels. Idempotent (deterministic keys + ON CONFLICT DO NOTHING), safe to run every cycle.
 *  1. new incidents -> every enabled, non-policy-only channel (only incidents opened after the channel was created)
 *  2. escalation-policy steps that are due (delay 0 = failure notice; later steps are 'escalation' and only while the incident is unacknowledged)
 *  3. one recovery notice per channel that actually announced the incident
 */
export async function queueChannelNotifications(client: PoolClient) {
  await client.query(
    `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, channel_id, next_attempt_at)
     SELECT i.id, ch.kind, 'failure', 'ch:' || ch.id || ':failure:' || i.id, ch.id,
            COALESCE((SELECT b.next_attempt_at FROM notifications b WHERE b.incident_id = i.id AND b.channel = 'teams' AND b.event_type = 'failure' LIMIT 1), now())
     FROM notifications src
     JOIN incidents i ON i.id = src.incident_id AND i.status IN ('open', 'acknowledged')
     CROSS JOIN notification_channels ch
     WHERE src.channel = 'dashboard' AND src.event_type = 'failure' AND src.created_at > now() - interval '1 day'
       AND ch.enabled AND NOT ch.policy_only AND src.created_at >= ch.created_at
     ON CONFLICT DO NOTHING`,
  );
  await client.query(
    `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, channel_id, message)
     SELECT i.id, ch.kind, CASE WHEN st.delay_minutes = 0 THEN 'failure' ELSE 'escalation' END,
            'ch:' || ch.id || ':policy:' || i.id || ':' || st.step_order, ch.id, 'policy step ' || st.step_order
     FROM incidents i
     JOIN checks c ON c.id = i.check_id AND c.archived_at IS NULL AND c.enabled = true AND c.paused_at IS NULL
     JOIN escalation_policies p ON p.enabled AND (p.server_id = c.server_id
          OR (p.server_id IS NULL AND NOT EXISTS (SELECT 1 FROM escalation_policies p2 WHERE p2.enabled AND p2.server_id = c.server_id)))
     JOIN escalation_steps st ON st.policy_id = p.id
     JOIN notification_channels ch ON ch.id = st.channel_id AND ch.enabled
     WHERE i.status IN ('open', 'acknowledged') AND i.opened_at > now() - interval '7 days'
       AND i.opened_at <= now() - (st.delay_minutes * interval '1 minute')
       AND (st.delay_minutes = 0 OR i.status = 'open')
       AND NOT (st.delay_minutes = 0 AND EXISTS (SELECT 1 FROM notifications f WHERE f.incident_id = i.id AND f.channel_id = ch.id AND f.event_type = 'failure'))
     ON CONFLICT DO NOTHING`,
  );
  await client.query(
    `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, channel_id)
     SELECT DISTINCT f.incident_id, f.channel, 'recovery', 'ch:' || f.channel_id || ':recovery:' || f.incident_id, f.channel_id
     FROM notifications f
     JOIN incidents i ON i.id = f.incident_id AND i.status = 'resolved' AND i.resolved_at > now() - interval '1 day'
     WHERE f.channel_id IS NOT NULL AND f.event_type IN ('failure', 'escalation') AND f.status = 'sent'
     ON CONFLICT DO NOTHING`,
  );
}
