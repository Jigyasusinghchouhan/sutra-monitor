import nodemailer from "nodemailer";
import { PoolClient } from "pg";
import { decryptSecret } from "./secrets.js";
import { safeFetch } from "./safe-fetch.js";
import { validateResolvedTarget, validateTargetHost } from "./net-guard.js";
import { isWithinWorkingHours, type NotificationSchedule } from "./notification-schedule.js";
import { queueOnCallNotifications } from "./on-call.js";
import { deliverGroupedToChannel, deliverToChannel, isChannelKind, isGroupableKind, loadChannels, queueChannelNotifications, type ChannelKind, type ChannelRow } from "./channels.js";
import { emailHtml, emailSubject, emailText, notificationSubject, powerAutomatePayload, teamsAdaptiveCard, teamsGroupedCard } from "./formatters.js";
export { emailHtml, notificationFacts, notificationView, type NotificationView } from "./formatters.js";

type Channel = "teams" | "smtp" | "power_automate" | ChannelKind;
type EventType = "failure" | "recovery" | "reminder" | "escalation" | "delivery_failure";
export type Notification = {
  id: string; channel: Channel; eventType: EventType; attempts: number; maxAttempts: number; incidentStatus: string; message: string | null;
  /** notification_channels.id for the extra channels (slack / teams_webhook / pagerduty / webhook); null for the built-in ones. */
  channelId?: string | null; checkId?: string;
  checkName: string; checkType: string; serverId: string | null; serverName: string | null; summary: string; severity: string; incidentId: string; openedAt: string;
  // context for the enriched alert (see notificationView)
  environment: string | null; config: Record<string, unknown> | null; image: string | null; resolvedAt: string | null; autoResolved: boolean; failureDetail: unknown;
};
type Settings = {
  teamsWebhook: string | null; smtpHost: string | null; smtpPort: number; smtpSecure: boolean;
  smtpUser: string | null; smtpPassword: string | null; smtpFrom: string | null; smtpTo: string | null;
  powerAutomateUrl: string | null; escalationTeamsWebhook: string | null;
  /** Explicit switches (default on). Off = nothing is queued or sent on that channel, the stored URL is kept. */
  powerAutomateEnabled: boolean; escalationEnabled: boolean;
  /** Alert grouping: failure notices are held this long after the incident opens so related ones leave as one message (0 = off). */
  groupWindowSeconds?: number;
};

async function loadSettings(client: PoolClient): Promise<Settings> {
  const result = await client.query("SELECT teams_webhook_ciphertext, smtp_host_ciphertext, smtp_port, smtp_secure, smtp_user_ciphertext, smtp_password_ciphertext, smtp_from, smtp_to_ciphertext, power_automate_url_ciphertext, escalation_teams_webhook_ciphertext, power_automate_enabled, escalation_enabled, group_window_seconds FROM notification_settings WHERE id = true");
  const row = result.rows[0];
  return {
    teamsWebhook: row ? decryptSecret(row.teams_webhook_ciphertext) : process.env.MONITOR_TEAMS_WEBHOOK_URL ?? null,
    smtpHost: row ? decryptSecret(row.smtp_host_ciphertext) : process.env.MONITOR_SMTP_HOST ?? null,
    smtpPort: row?.smtp_port ?? Number(process.env.MONITOR_SMTP_PORT ?? 587),
    smtpSecure: row?.smtp_secure ?? process.env.MONITOR_SMTP_SECURE === "true",
    smtpUser: row ? decryptSecret(row.smtp_user_ciphertext) : process.env.MONITOR_SMTP_USER ?? null,
    smtpPassword: row ? decryptSecret(row.smtp_password_ciphertext) : process.env.MONITOR_SMTP_PASSWORD ?? null,
    smtpFrom: row?.smtp_from ?? process.env.MONITOR_SMTP_FROM ?? null,
    smtpTo: row ? decryptSecret(row.smtp_to_ciphertext) : process.env.MONITOR_SMTP_TO ?? null,
    powerAutomateUrl: row ? decryptSecret(row.power_automate_url_ciphertext) : process.env.MONITOR_POWER_AUTOMATE_URL ?? null,
    escalationTeamsWebhook: row ? decryptSecret(row.escalation_teams_webhook_ciphertext) : null,
    powerAutomateEnabled: row?.power_automate_enabled ?? true,
    escalationEnabled: row?.escalation_enabled ?? true,
    groupWindowSeconds: row?.group_window_seconds ?? 0,
  };
}

const SEND_TIMEOUT_MS = 10_000;
const SEND_CONCURRENCY = 5;
const PASS_BUDGET_MS = 60_000;
const LEASE_SECONDS = 120;
const BATCH_SIZE = 20;

/** Why a notification cannot be sent right now because the channel isn't set up. Not a failure:
 * it is recorded as 'skipped' with this reason so the UI can show it, and it never burns retries. */
function configProblem(notification: Notification, settings: Settings): string | null {
  if (isChannelKind(notification.channel)) return null; // extra channels are validated against their notification_channels row in processNotifications
  if (notification.channel === "teams") {
    if (notification.eventType === "escalation") return settings.escalationTeamsWebhook ? null : "escalation webhook not configured";
    return settings.teamsWebhook ? null : "Teams webhook not configured";
  }
  if (notification.channel === "power_automate") return settings.powerAutomateUrl ? null : "Power Automate URL not configured";
  return settings.smtpHost && settings.smtpFrom && settings.smtpTo ? null : "SMTP settings incomplete";
}

async function postJson(url: string, payload: unknown, label: string) {
  if (!/^https:\/\//i.test(url) && process.env.MONITOR_ALLOW_PRIVATE_TARGETS !== "true") throw new Error(`${label} webhook must be https://`);
  const response = await safeFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), followRedirects: false, timeoutMs: SEND_TIMEOUT_MS });
  if (response.status < 200 || response.status >= 300) throw new Error(`${label} returned ${response.status}`);
}

async function deliver(notification: Notification, settings: Settings, channels?: Map<string, ChannelRow>, client?: PoolClient) {
  const subject = notificationSubject(notification);
  if (isChannelKind(notification.channel)) {
    const channel = notification.channelId ? channels?.get(notification.channelId) : undefined;
    if (!channel) throw new Error("notification channel no longer exists");
    await deliverToChannel(notification, channel, { host: settings.smtpHost, port: settings.smtpPort, secure: settings.smtpSecure, user: settings.smtpUser, password: settings.smtpPassword, from: settings.smtpFrom }, client);
  } else if (notification.channel === "teams") {
    const url = notification.eventType === "escalation" ? settings.escalationTeamsWebhook : settings.teamsWebhook;
    if (!url) throw new Error("Teams webhook is not configured");
    await postJson(url, teamsAdaptiveCard(notification), "Teams");
  } else if (notification.channel === "power_automate") {
    if (!settings.powerAutomateUrl) throw new Error("Power Automate webhook is not configured");
    await postJson(settings.powerAutomateUrl, powerAutomatePayload(notification, subject), "Power Automate");
  } else {
    if (!settings.smtpHost || !settings.smtpFrom || !settings.smtpTo) throw new Error("SMTP notification settings are incomplete");
    // The SMTP host is operator-supplied: it must not be usable to probe internal services.
    const hostCheck = validateTargetHost(settings.smtpHost);
    if (!hostCheck.ok) throw new Error(hostCheck.error);
    const resolved = await validateResolvedTarget(settings.smtpHost);
    if (!resolved.ok) throw new Error(resolved.error);
    const mailer = nodemailer.createTransport({
      host: settings.smtpHost, port: settings.smtpPort, secure: settings.smtpSecure,
      auth: settings.smtpUser ? { user: settings.smtpUser, pass: settings.smtpPassword ?? undefined } : undefined,
      connectionTimeout: SEND_TIMEOUT_MS, greetingTimeout: SEND_TIMEOUT_MS, socketTimeout: 20_000,
    });
    try {
      const mailSubject = emailSubject(notification);
      await mailer.sendMail({ from: settings.smtpFrom, to: settings.smtpTo, subject: mailSubject, text: emailText(notification, mailSubject), html: emailHtml(notification, mailSubject) });
    } finally {
      mailer.close();
    }
  }
}

async function markSent(client: PoolClient, notifications: Notification[]) {
  const ids = notifications.map((n) => n.id);
  // Conditional on still holding the lease: a row another worker already reclaimed is not overwritten.
  const done = await client.query("UPDATE notifications SET status = 'sent', sent_at = now(), last_attempt_at = now(), lease_until = NULL, error_detail = NULL WHERE id = ANY($1) AND status = 'sending' RETURNING id", [ids]);
  const doneIds = new Set((done.rows as Array<{ id: string }>).map((r) => r.id));
  // escalated_at records a REAL escalation: set only once an escalation message was actually delivered.
  const escalated = notifications.filter((n) => n.eventType === "escalation" && doneIds.has(n.id)).map((n) => n.incidentId);
  if (escalated.length > 0) await client.query("UPDATE incidents SET escalated_at = now() WHERE id = ANY($1) AND escalated_at IS NULL", [escalated]);
}

async function markSkipped(client: PoolClient, notification: Notification, reason: string) {
  // A skip is not an attempt: give back the attempt that was counted at claim time.
  await client.query("UPDATE notifications SET status = 'skipped', skip_reason = $2, lease_until = NULL, last_attempt_at = now(), attempts = GREATEST(attempts - 1, 0) WHERE id = $1 AND status = 'sending'", [notification.id, reason]);
}

/** attempts was already incremented when the row was claimed. */
async function markFailed(client: PoolClient, notifications: Notification[], error: unknown, settings: Settings) {
  const detail = (error instanceof Error ? error.message : "Notification failed").slice(0, 500);
  for (const notification of notifications) {
    if (notification.attempts >= notification.maxAttempts) {
      await client.query("UPDATE notifications SET status = 'exhausted', lease_until = NULL, last_attempt_at = now(), error_detail = $2 WHERE id = $1 AND status = 'sending'", [notification.id, detail]);
      console.error(JSON.stringify({ event: "notification_exhausted", notificationId: notification.id, channel: notification.channel, incidentId: notification.incidentId, error: detail }));
      await raiseDeliveryFailure(client, notification, detail, settings);
    } else {
      // exponential backoff 15s,30s,60s… capped at 15 minutes, with up to 20% jitter
      const base = Math.min(900, 15 * 2 ** (notification.attempts - 1));
      const delay = Math.round(base * (1 + Math.random() * 0.2));
      await client.query(
        "UPDATE notifications SET status = 'retrying', lease_until = NULL, last_attempt_at = now(), next_attempt_at = now() + ($2 * interval '1 second'), error_detail = $3 WHERE id = $1 AND status = 'sending'",
        [notification.id, delay, detail],
      );
    }
  }
}

/** A notification ran out of retries: never drop it silently. Surface it in the UI (system_alerts)
 * and try to tell people through a DIFFERENT, configured channel. */
async function raiseDeliveryFailure(client: PoolClient, notification: Notification, detail: string, settings: Settings) {
  await client.query(
    `INSERT INTO system_alerts (kind, message, detail) VALUES ('notifications_exhausted', $1, $2)
     ON CONFLICT (kind) WHERE resolved_at IS NULL DO UPDATE SET message = EXCLUDED.message, detail = EXCLUDED.detail`,
    ["One or more notifications could not be delivered after all retries. Check Settings → Notifications and retry from the incident page.", JSON.stringify({ lastChannel: notification.channel, lastIncidentId: notification.incidentId, lastError: detail })],
  );
  if (notification.eventType === "delivery_failure") return; // never cascade
  const alternatives = (["smtp", "teams", "power_automate"] as Channel[]).filter((c) => c !== notification.channel);
  const probe = (channel: Channel) => configProblem({ ...notification, channel, eventType: "failure" }, settings) === null;
  const alternative = alternatives.find(probe);
  if (!alternative) return;
  const message = `A ${notification.eventType} notification for "${notification.checkName}" could not be delivered via ${notification.channel} after ${notification.attempts} attempts (${detail}). Incident: ${notification.summary}`;
  await client.query(
    `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, message) VALUES ($1, $2, 'delivery_failure', $3, $4) ON CONFLICT DO NOTHING`,
    [notification.incidentId, alternative, `${alternative}:delivery_failure:${notification.id}`, message],
  );
}

/** Atomic claim: one statement flips due rows to 'sending' under a lease and counts the attempt, so
 * two workers can never claim the same row, and a worker that dies mid-send leaves a lease that
 * expires and is recovered (at-least-once delivery; the attempt is already counted so a poison row
 * cannot loop forever). */
async function claimDue(client: PoolClient, groupWindowSeconds = 0): Promise<Notification[]> {
  const abandoned = await client.query(
    `UPDATE notifications SET status = 'exhausted', lease_until = NULL, error_detail = COALESCE(error_detail, 'worker died while sending, retries exhausted')
     WHERE status = 'sending' AND lease_until < now() AND attempts >= max_attempts RETURNING id`,
  );
  if ((abandoned.rowCount ?? 0) > 0) {
    await client.query(
      `INSERT INTO system_alerts (kind, message, detail) VALUES ('notifications_exhausted', $1, $2) ON CONFLICT (kind) WHERE resolved_at IS NULL DO UPDATE SET message = EXCLUDED.message, detail = EXCLUDED.detail`,
      ["One or more notifications could not be delivered after all retries (the worker died while sending). Retry from the incident page.", JSON.stringify({ count: abandoned.rowCount })],
    );
  }
  const claimed = await client.query(
    `WITH due AS (
       SELECT id FROM notifications
       WHERE channel IN ('teams', 'smtp', 'power_automate', 'slack', 'teams_webhook', 'pagerduty', 'webhook', 'google_chat', 'email', 'web_push')
         AND ((status IN ('pending', 'retrying') AND next_attempt_at <= now()) OR (status = 'sending' AND lease_until < now()))
         -- F04: failure/reminder/automatic-escalation rows of a SNOOZED check are not claimed. They stay in their current
         -- state (no attempt counted, nothing marked skipped) and go out on the first pass after snoozed_until, if the
         -- incident is still open by then (otherwise the incident_resolved_before_delivery skip below applies).
         -- Recovery and delivery_failure rows, and a manual escalation (an explicit human request), are not held.
         -- Alert grouping: a brand-new failure notice waits out the grouping window so related failures leave together.
         AND NOT ($2::int > 0 AND event_type = 'failure' AND status = 'pending' AND created_at > now() - ($2::int * interval '1 second'))
         AND NOT (event_type IN ('failure', 'reminder', 'escalation') AND message IS DISTINCT FROM 'manual'
                  AND EXISTS (SELECT 1 FROM incidents si JOIN checks sc ON sc.id = si.check_id
                              WHERE si.id = notifications.incident_id AND sc.snoozed_until > now()))
       ORDER BY created_at ASC LIMIT ${BATCH_SIZE}
       FOR UPDATE SKIP LOCKED
     )
     UPDATE notifications n SET status = 'sending', lease_until = now() + ($1 * interval '1 second'), attempts = n.attempts + 1, last_attempt_at = now()
     FROM due WHERE n.id = due.id RETURNING n.id`,
    [LEASE_SECONDS, groupWindowSeconds],
  );
  if (claimed.rowCount === 0) return [];
  const result = await client.query(
    `SELECT n.id, n.channel, n.channel_id AS "channelId", c.id AS "checkId", n.event_type AS "eventType", n.attempts, n.max_attempts AS "maxAttempts", n.message,
            c.name AS "checkName", c.check_type AS "checkType", c.server_id AS "serverId", s.display_name AS "serverName",
            i.id AS "incidentId", i.status AS "incidentStatus", i.summary, i.severity, i.opened_at AS "openedAt", i.resolved_at AS "resolvedAt", i.auto_resolved AS "autoResolved",
            s.environment, c.config - ARRAY['authPasswordCiphertext', 'authPassword', 'headers', 'body', 'authUsername'] AS config,
            (SELECT d.image FROM server_docker_containers d WHERE d.server_id = c.server_id AND c.check_type = 'docker_container' AND d.name = c.config->>'container' LIMIT 1) AS image,
            fr.detail AS "failureDetail"
     FROM notifications n
     JOIN incidents i ON i.id = n.incident_id
     JOIN checks c ON c.id = i.check_id
     LEFT JOIN servers s ON s.id = c.server_id
     LEFT JOIN LATERAL (SELECT x.detail FROM check_results x WHERE x.check_id = c.id AND x.status = 'fail' AND x.received_at <= COALESCE(i.resolved_at, now()) ORDER BY x.received_at DESC LIMIT 1) fr ON true
     WHERE n.id = ANY($1) ORDER BY n.created_at ASC`,
    [claimed.rows.map((r) => r.id)],
  );
  return result.rows as Notification[];
}

/** Working-hours schedules (enabled ones only) of the servers behind a batch of notifications, keyed by server id. */
async function loadSchedules(client: PoolClient, serverIds: string[]): Promise<Map<string, NotificationSchedule>> {
  if (serverIds.length === 0) return new Map();
  const r = await client.query(
    `SELECT server_id AS "serverId", enabled, timezone, days, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end"
       FROM server_notification_schedules WHERE enabled AND server_id = ANY($1::uuid[])`, [serverIds]);
  return new Map((r.rows as Array<{ serverId: string; enabled: boolean; timezone: string; days: number[]; start: string; end: string }>)
    .map((s) => [s.serverId, { enabled: s.enabled, timezone: s.timezone, days: s.days.map(Number), start: s.start, end: s.end }]));
}

/**
 * Outside a server's working hours its alert notifications are DISCARDED (never queued for later, no summary when hours resume).
 * Exempt: delivery_failure notices (they report on the notification system itself, not on the server) and a manual escalation
 * (an administrator explicitly asked for it). The incident itself is untouched: only the message is dropped.
 */
export const suppressedBySchedule = (n: Pick<Notification, "serverId" | "eventType" | "message">, schedules: Map<string, NotificationSchedule>, now: Date): boolean =>
  Boolean(n.serverId) && n.eventType !== "delivery_failure" && !(n.eventType === "escalation" && n.message === "manual")
  && !isWithinWorkingHours(schedules.get(n.serverId as string), now);

/** Maintenance windows in effect right now (same open-ended cap as incidents.ts activeMaintenanceWindow). */
export type ActiveMaintenance = { scope: "server" | "check"; serverId: string | null; checkId: string | null };
async function loadActiveMaintenance(client: PoolClient): Promise<ActiveMaintenance[]> {
  const hours = Number(process.env.MONITOR_MAINTENANCE_OPEN_ENDED_MAX_HOURS ?? 24);
  const r = await client.query(
    `SELECT scope, server_id AS "serverId", check_id AS "checkId" FROM maintenance_windows
     WHERE ended_at IS NULL AND starts_at <= now()
       AND ((ends_at IS NOT NULL AND ends_at > now()) OR (ends_at IS NULL AND starts_at > now() - make_interval(hours => $1)))`, [hours]);
  return r.rows as ActiveMaintenance[];
}

/**
 * A maintenance window silences alerts for its server / check: new failure notices, reminders and automatic escalations that come due
 * while it is in effect are discarded (also for incidents that were already open when the window started). Recovery notices (they close
 * out what was announced), delivery_failure notices and a manual escalation (an explicit human request) are exempt.
 */
export const suppressedByMaintenance = (n: Pick<Notification, "serverId" | "checkId" | "eventType" | "message">, windows: ActiveMaintenance[]): boolean =>
  ["failure", "reminder", "escalation"].includes(n.eventType) && !(n.eventType === "escalation" && n.message === "manual")
  && windows.some((w) => (w.scope === "server" && Boolean(n.serverId) && w.serverId === n.serverId) || (w.scope === "check" && Boolean(n.checkId) && w.checkId === n.checkId));

export async function processNotifications(client: PoolClient, now: Date = new Date()) {
  const settings = await loadSettings(client);
  try { await queueChannelNotifications(client); }
  catch (error) { console.error(JSON.stringify({ event: "channel_queueing_failed", error: error instanceof Error ? error.message : String(error) })); }
  try { await queueOnCallNotifications(client, now); }
  catch (error) { console.error(JSON.stringify({ event: "on_call_queueing_failed", error: error instanceof Error ? error.message : String(error) })); }
  const rows = await claimDue(client, settings.groupWindowSeconds ?? 0);
  const channels = await loadChannels(client, [...new Set(rows.map((r) => r.channelId).filter((c): c is string => Boolean(c)))]);
  const maintenance = rows.length > 0 ? await loadActiveMaintenance(client) : [];
  const schedules = await loadSchedules(client, [...new Set(rows.map((r) => r.serverId).filter((s): s is string => Boolean(s)))]);

  const deliverable: Notification[] = [];
  for (const notification of rows) {
    if (suppressedBySchedule(notification, schedules, now)) { await markSkipped(client, notification, "outside_working_hours"); continue; }
    if (suppressedByMaintenance(notification, maintenance)) { await markSkipped(client, notification, "maintenance_window"); continue; }
    // A channel switched off in the settings: nothing goes out on it, and what was already queued is discarded for good (not a failure).
    if ((notification.channel === "power_automate" && !settings.powerAutomateEnabled) || (notification.eventType === "escalation" && !isChannelKind(notification.channel) && !settings.escalationEnabled)) { await markSkipped(client, notification, "channel_disabled"); continue; }
    if (isChannelKind(notification.channel)) {
      const channel = notification.channelId ? channels.get(notification.channelId) : undefined;
      if (!channel) { await markSkipped(client, notification, "channel_not_configured: channel deleted or unreadable"); continue; }
      if (!channel.enabled) { await markSkipped(client, notification, "channel_disabled"); continue; }
    }
    const problem = configProblem(notification, settings);
    if (problem) { await markSkipped(client, notification, `channel_not_configured: ${problem}`); continue; }
    // A failure/reminder/escalation for an incident that has since recovered is stale noise.
    if (["failure", "reminder", "escalation"].includes(notification.eventType) && notification.incidentStatus === "resolved") {
      await markSkipped(client, notification, "incident_resolved_before_delivery");
      continue;
    }
    // An automatic escalation says "unacknowledged": don't send it if someone acknowledged meanwhile (a manual
    // escalation, flagged message='manual', is an explicit human request and always goes out).
    if (notification.eventType === "escalation" && notification.message !== "manual" && notification.incidentStatus === "acknowledged") {
      await markSkipped(client, notification, "incident_acknowledged_before_escalation");
      continue;
    }
    deliverable.push(notification);
  }

  // Group only 'failure' notifications of the chat-style channels (Teams, Slack, Teams webhooks) that share a server — one bad
  // host tripping several checks at once. Everything else is sent individually.
  const groupable = new Map<string, Notification[]>();
  const individual: Notification[] = [];
  for (const notification of deliverable) {
    if ((notification.channel === "teams" || isGroupableKind(notification.channel)) && notification.eventType === "failure" && notification.serverId) {
      const key = `${notification.channel}:${notification.channelId ?? ""}:${notification.serverId}`;
      const bucket = groupable.get(key) ?? [];
      bucket.push(notification);
      groupable.set(key, bucket);
    } else {
      individual.push(notification);
    }
  }

  // Sends are network-bound: run them with bounded concurrency under a per-pass time budget, so a blackholed
  // endpoint (every send timing out) cannot make one pass take minutes and starve the rest of the worker cycle.
  const tasks: Array<{ ids: string[]; run: () => Promise<void> }> = [];
  for (const bucket of groupable.values()) {
    if (bucket.length < 2) { individual.push(...bucket); continue; }
    tasks.push({ ids: bucket.map((n) => n.id), run: async () => {
      try {
        const channel = bucket[0].channelId ? channels.get(bucket[0].channelId) : undefined;
        if (isChannelKind(bucket[0].channel)) await deliverGroupedToChannel(bucket, bucket[0].serverName, channel!);
        else await postJson(settings.teamsWebhook!, teamsGroupedCard(bucket, bucket[0].serverName), "Teams");
        await markSent(client, bucket);
      } catch (error) { await markFailed(client, bucket, error, settings); }
    } });
  }
  for (const notification of individual) {
    tasks.push({ ids: [notification.id], run: async () => {
      try { await deliver(notification, settings, channels, client); await markSent(client, [notification]); }
      catch (error) { await markFailed(client, [notification], error, settings); }
    } });
  }
  const deadline = Date.now() + PASS_BUDGET_MS;
  let next = 0;
  const unstarted: string[] = [];
  await Promise.all(Array.from({ length: Math.min(SEND_CONCURRENCY, tasks.length) }, async () => {
    while (next < tasks.length) {
      const task = tasks[next++];
      if (Date.now() > deadline) { unstarted.push(...task.ids); continue; }
      await task.run();
    }
  }));
  if (unstarted.length > 0) {
    // Not attempted this pass: hand the lease back (and the counted attempt) so they go out next pass.
    await client.query("UPDATE notifications SET status = 'pending', lease_until = NULL, attempts = GREATEST(attempts - 1, 0) WHERE id = ANY($1) AND status = 'sending'", [unstarted]);
    console.warn(JSON.stringify({ event: "notification_pass_budget_exceeded", deferred: unstarted.length }));
  }

  // The "needs attention" signal clears itself once nothing exhausted remains.
  await client.query(
    `UPDATE system_alerts SET resolved_at = now() WHERE kind = 'notifications_exhausted' AND resolved_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM notifications WHERE status = 'exhausted' AND created_at > now() - interval '7 days')`,
  );
}

// F14 (per-person alert preferences, apps/worker/src/subscriptions.ts) reuses the team channels' settings loader and the
// exact same senders/formatters (Teams Adaptive Card, HTML + text email) for its personal email_user / teams_user rows.
export { loadSettings as loadNotificationSettings, deliver as deliverNotification };
export type { Settings as NotificationSettings };
