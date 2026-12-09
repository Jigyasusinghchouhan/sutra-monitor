// F14: per-person alert preferences — worker side.
//
//   fanOutSubscriberNotifications  for every failure / recovery / escalation that was queued for an incident, queue one
//                                  personal row per matching subscriber and channel (email_user / teams_user).
//   processSubscriberNotifications deliver those rows with the SAME leased state machine as the team channels
//                                  (pending -> sending under a lease -> sent | retrying (backoff) | skipped | exhausted),
//                                  through the SAME senders/formatters (deliverNotification in notifications.ts).
//
// Source rows: the in-app 'dashboard' failure/recovery rows (written for EVERY incident open/resolve — by the worker and
// by a manual resolve in the API) and the 'teams' escalation row (automatic or manual). Fanning out from them, instead of
// hooking each INSERT site, keeps incidents.ts/notifications.ts untouched and also covers manual resolves/escalations.
// Every insert is idempotent (unique idempotency_key that embeds the subscriber id), so re-scanning is harmless.
//
// Quiet hours: a row whose subscriber is inside quiet hours (their timezone) stays PENDING with next_attempt_at = the end
// of the quiet window — never 'skipped'. It is re-checked when claimed (preferences may have changed meanwhile).
import type { PoolClient } from "pg";
import { decryptSecret } from "./secrets.js";
import { deliverNotification, loadNotificationSettings, type Notification, type NotificationSettings } from "./notifications.js";
import { matchesSubscription, quietHoldUntil, type QuietHours, type SubscriptionRule } from "./subscription-rules.js";

export const PERSONAL_CHANNELS = ["email_user", "teams_user"] as const;
export type PersonalChannel = (typeof PERSONAL_CHANNELS)[number];

/** How far back the fan-out looks for source rows (a worker outage shorter than this loses nothing). */
const FANOUT_WINDOW_MINUTES = Math.max(5, Math.round(Number(process.env.MONITOR_SUBSCRIBER_FANOUT_WINDOW_MINUTES ?? 120)) || 120);
const LEASE_SECONDS = 120;
const BATCH_SIZE = 20;
const SEND_CONCURRENCY = 5;
const PASS_BUDGET_MS = 30_000;

/** `${channel}:${eventType}:${sourceRef}:${subscriberId}` — sourceRef is the incident id for failure/recovery (one per
 * incident) and the source escalation row id for escalations. Mirrors the SQL in fanOutSubscriberNotifications. */
export function subscriberKey(channel: PersonalChannel, eventType: string, sourceRef: string, subscriberId: string): string {
  return `${channel}:${eventType}:${sourceRef}:${subscriberId}`;
}

type Candidate = SubscriptionRule & QuietHours & {
  sourceId: string; incidentId: string; eventType: string; sourceRef: string; message: string | null;
  severity: string; serverId: string | null; subscriberId: string; hasEmail: boolean; hasWebhook: boolean; holdUntil: Date | null;
};

/** Queue personal rows for matching subscribers. Returns how many rows were inserted. */
export async function fanOutSubscriberNotifications(client: PoolClient, now: Date = new Date()): Promise<number> {
  const result = await client.query(
    `SELECT src.id AS "sourceId", src.incident_id AS "incidentId", src.event_type AS "eventType", src.message,
            (CASE WHEN src.event_type = 'escalation' THEN src.id ELSE src.incident_id END)::text AS "sourceRef",
            i.severity, c.server_id AS "serverId",
            s.admin_id AS "subscriberId", s.personal_email IS NOT NULL AS "hasEmail", s.teams_webhook_ciphertext IS NOT NULL AS "hasWebhook",
            s.paused, s.event_types AS "eventTypes", s.min_severity AS "minSeverity", s.server_scope AS "serverScope", s.server_ids::text[] AS "serverIds",
            s.quiet_start::text AS "quietStart", s.quiet_end::text AS "quietEnd", s.timezone,
            -- a failure notice deferred by the flapping cooldown is deferred for subscribers too (untouched team rows keep the original hold)
            (SELECT max(b.next_attempt_at) FROM notifications b
              WHERE src.event_type = 'failure' AND b.incident_id = src.incident_id AND b.event_type = 'failure'
                AND b.channel IN ('teams', 'smtp', 'power_automate') AND b.attempts = 0) AS "holdUntil"
     FROM notifications src
     JOIN incidents i ON i.id = src.incident_id
     JOIN checks c ON c.id = i.check_id
     JOIN alert_subscriptions s ON s.paused = false AND src.event_type = ANY (s.event_types) AND s.created_at <= src.created_at
     JOIN admins a ON a.id = s.admin_id AND a.is_active = true
     WHERE src.created_at > now() - make_interval(mins => $1)
       AND src.channel IN ('dashboard', 'teams') AND src.event_type IN ('failure', 'recovery', 'escalation')
       AND ((src.channel = 'dashboard' AND src.event_type IN ('failure', 'recovery')) OR (src.channel = 'teams' AND src.event_type = 'escalation'))
       AND (src.event_type = 'recovery' OR i.status <> 'resolved')
       AND (s.personal_email IS NOT NULL OR s.teams_webhook_ciphertext IS NOT NULL)
       AND NOT EXISTS (
         SELECT 1 FROM notifications x WHERE x.idempotency_key IN (
           'email_user:' || src.event_type || ':' || (CASE WHEN src.event_type = 'escalation' THEN src.id ELSE src.incident_id END)::text || ':' || s.admin_id::text,
           'teams_user:' || src.event_type || ':' || (CASE WHEN src.event_type = 'escalation' THEN src.id ELSE src.incident_id END)::text || ':' || s.admin_id::text))
     ORDER BY src.created_at ASC`,
    [FANOUT_WINDOW_MINUTES],
  );

  let inserted = 0;
  for (const row of result.rows as Candidate[]) {
    if (!matchesSubscription(row, { eventType: row.eventType, severity: row.severity, serverId: row.serverId })) continue;
    const quietUntil = quietHoldUntil(now, row);
    const holds = [row.holdUntil ? new Date(row.holdUntil).getTime() : null, quietUntil ? quietUntil.getTime() : null].filter((t): t is number => t !== null);
    const nextAttemptAt = holds.length > 0 ? new Date(Math.max(...holds)) : null; // null -> now() in SQL
    const channels: PersonalChannel[] = [];
    if (row.hasEmail) channels.push("email_user");
    if (row.hasWebhook) channels.push("teams_user");
    for (const channel of channels) {
      // A recovery is only meaningful where the failure was announced: this subscriber's own failure row on this channel
      // was sent, or (they had none, e.g. not subscribed to failures) some external channel did announce it. A failure
      // held by quiet hours and then skipped because the incident recovered gets no "Recovery" either.
      const r = await client.query(
        `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, next_attempt_at, subscriber_id, message)
         SELECT $1::uuid, $2::text, $3::text, $4::text, COALESCE($5::timestamptz, now()), $6::uuid, $7::text
         WHERE $3::text <> 'recovery'
            OR EXISTS (SELECT 1 FROM notifications f WHERE f.incident_id = $1::uuid AND f.event_type = 'failure' AND f.channel = $2::text AND f.subscriber_id = $6::uuid AND f.status = 'sent')
            OR (NOT EXISTS (SELECT 1 FROM notifications f WHERE f.incident_id = $1::uuid AND f.event_type = 'failure' AND f.channel = $2::text AND f.subscriber_id = $6::uuid)
                AND EXISTS (SELECT 1 FROM notifications f WHERE f.incident_id = $1::uuid AND f.event_type = 'failure' AND f.channel <> 'dashboard' AND f.status = 'sent'))
         ON CONFLICT DO NOTHING`,
        [row.incidentId, channel, row.eventType, subscriberKey(channel, row.eventType, row.sourceRef, row.subscriberId), nextAttemptAt, row.subscriberId, row.eventType === "escalation" ? row.message : null],
      );
      inserted += r.rowCount ?? 0;
    }
  }
  return inserted;
}

export type PersonalNotification = Omit<Notification, "channel"> & SubscriptionRule & QuietHours & {
  channel: PersonalChannel; subscriberId: string; subscriptionExists: boolean; subscriberActive: boolean;
  personalEmail: string | null; webhookCiphertext: string | null;
};

/** Same atomic claim as claimDue in notifications.ts, restricted to the personal channels (which the team claim never
 * touches). An expired lease is recovered; a row that already used all its attempts is left to the team claim's
 * "abandoned -> exhausted" sweep, which runs first every cycle and covers every channel. The F04 snooze hold is the same
 * as claimDue's. The fan-out needs no snooze guard of its own: it only queues pending rows (idempotently) and the hold is
 * applied here at claim time, exactly as for the team rows; skipping at fan-out instead would lose the failure for good
 * once the source row aged out of the fan-out window during a long snooze. */
async function claimPersonal(client: PoolClient): Promise<PersonalNotification[]> {
  const claimed = await client.query(
    `WITH due AS (
       SELECT id FROM notifications
       WHERE channel IN ('email_user', 'teams_user')
         AND ((status IN ('pending', 'retrying') AND next_attempt_at <= now()) OR (status = 'sending' AND lease_until < now() AND attempts < max_attempts))
         -- F04 (same filter as claimDue): failure/reminder/automatic-escalation rows of a SNOOZED check are not claimed.
         -- They stay in their current state (no attempt counted, nothing marked skipped) and go out on the first pass
         -- after snoozed_until if the incident is still open (otherwise personalSkipReason's incident_resolved_before_delivery
         -- applies). Recovery rows and a manual escalation (message = 'manual', copied from the source row) are not held.
         AND NOT (event_type IN ('failure', 'reminder', 'escalation') AND message IS DISTINCT FROM 'manual'
                  AND EXISTS (SELECT 1 FROM incidents si JOIN checks sc ON sc.id = si.check_id
                              WHERE si.id = notifications.incident_id AND sc.snoozed_until > now()))
       ORDER BY created_at ASC LIMIT ${BATCH_SIZE}
       FOR UPDATE SKIP LOCKED
     )
     UPDATE notifications n SET status = 'sending', lease_until = now() + ($1 * interval '1 second'), attempts = n.attempts + 1, last_attempt_at = now()
     FROM due WHERE n.id = due.id RETURNING n.id`,
    [LEASE_SECONDS],
  );
  if (claimed.rowCount === 0) return [];
  const result = await client.query(
    `SELECT n.id, n.channel, n.event_type AS "eventType", n.attempts, n.max_attempts AS "maxAttempts", n.message, n.subscriber_id AS "subscriberId",
            c.name AS "checkName", c.check_type AS "checkType", c.server_id AS "serverId", s.display_name AS "serverName",
            i.id AS "incidentId", i.status AS "incidentStatus", i.summary, i.severity, i.opened_at AS "openedAt", i.resolved_at AS "resolvedAt", i.auto_resolved AS "autoResolved",
            s.environment, c.config - ARRAY['authPasswordCiphertext', 'authPassword', 'headers', 'body', 'authUsername'] AS config,
            (SELECT d.image FROM server_docker_containers d WHERE d.server_id = c.server_id AND c.check_type = 'docker_container' AND d.name = c.config->>'container' LIMIT 1) AS image,
            fr.detail AS "failureDetail",
            sub.id IS NOT NULL AS "subscriptionExists", COALESCE(a.is_active, false) AS "subscriberActive",
            sub.personal_email AS "personalEmail", sub.teams_webhook_ciphertext AS "webhookCiphertext",
            COALESCE(sub.paused, false) AS paused, COALESCE(sub.event_types, '{}'::text[]) AS "eventTypes", COALESCE(sub.min_severity, 'critical') AS "minSeverity",
            COALESCE(sub.server_scope, 'selected') AS "serverScope", COALESCE(sub.server_ids::text[], '{}'::text[]) AS "serverIds",
            sub.quiet_start::text AS "quietStart", sub.quiet_end::text AS "quietEnd", COALESCE(sub.timezone, 'UTC') AS timezone
     FROM notifications n
     JOIN incidents i ON i.id = n.incident_id
     JOIN checks c ON c.id = i.check_id
     LEFT JOIN servers s ON s.id = c.server_id
     LEFT JOIN alert_subscriptions sub ON sub.admin_id = n.subscriber_id
     LEFT JOIN admins a ON a.id = n.subscriber_id
     LEFT JOIN LATERAL (SELECT x.detail FROM check_results x WHERE x.check_id = c.id AND x.status = 'fail' AND x.received_at <= COALESCE(i.resolved_at, now()) ORDER BY x.received_at DESC LIMIT 1) fr ON true
     WHERE n.id = ANY($1) ORDER BY n.created_at ASC`,
    [claimed.rows.map((r) => r.id)],
  );
  return result.rows as PersonalNotification[];
}

/** Why this personal row must not be sent (recorded as 'skipped' with this reason), or null. Pure. */
export function personalSkipReason(n: PersonalNotification, settings: Pick<NotificationSettings, "smtpHost" | "smtpFrom">): string | null {
  if (!n.subscriptionExists || !n.subscriberActive) return "subscriber_removed";
  if (n.paused) return "subscriber_paused";
  if (!matchesSubscription(n, { eventType: n.eventType, severity: n.severity, serverId: n.serverId })) return "subscription_no_longer_matches";
  if (["failure", "escalation"].includes(n.eventType) && n.incidentStatus === "resolved") return "incident_resolved_before_delivery";
  if (n.eventType === "escalation" && n.message !== "manual" && n.incidentStatus === "acknowledged") return "incident_acknowledged_before_escalation";
  if (n.channel === "email_user") {
    if (!n.personalEmail) return "channel_not_configured: no personal email address";
    if (!settings.smtpHost || !settings.smtpFrom) return "channel_not_configured: SMTP settings incomplete";
  } else if (!n.webhookCiphertext) {
    return "channel_not_configured: no personal webhook";
  }
  return null;
}

/** Reuses the team senders: email goes through the configured SMTP server to the personal address; the personal
 * webhook gets the same Adaptive Card the team channel gets (escalations included). */
async function deliverPersonal(n: PersonalNotification, settings: NotificationSettings) {
  if (n.channel === "email_user") {
    await deliverNotification({ ...n, channel: "smtp" as const }, { ...settings, smtpTo: n.personalEmail });
    return;
  }
  const url = decryptSecret(n.webhookCiphertext);
  if (!url) throw new Error("Personal webhook is not configured");
  await deliverNotification({ ...n, channel: "teams" as const }, { ...settings, teamsWebhook: url, escalationTeamsWebhook: url });
}

async function markPersonalSent(client: PoolClient, id: string) {
  await client.query("UPDATE notifications SET status = 'sent', sent_at = now(), last_attempt_at = now(), lease_until = NULL, error_detail = NULL WHERE id = $1 AND status = 'sending'", [id]);
}

async function markPersonalSkipped(client: PoolClient, id: string, reason: string) {
  // A skip is not an attempt: give back the attempt counted at claim time (same as markSkipped).
  await client.query("UPDATE notifications SET status = 'skipped', skip_reason = $2, lease_until = NULL, last_attempt_at = now(), attempts = GREATEST(attempts - 1, 0) WHERE id = $1 AND status = 'sending'", [id, reason]);
}

/** Quiet hours: NOT a skip and NOT an attempt. Back to pending (or retrying, if it had really been attempted before)
 * until the window ends. */
async function holdForQuietHours(client: PoolClient, id: string, until: Date) {
  await client.query(
    `UPDATE notifications SET status = CASE WHEN attempts > 1 THEN 'retrying' ELSE 'pending' END, attempts = GREATEST(attempts - 1, 0),
       lease_until = NULL, next_attempt_at = $2 WHERE id = $1 AND status = 'sending'`,
    [id, until],
  );
}

/** Same backoff as the team channels (15s, 30s, 60s… capped at 15 min, +20% jitter). A personal channel that runs out of
 * retries becomes 'exhausted' (visible in the incident's notification list) but does not page the team channels. */
async function markPersonalFailed(client: PoolClient, n: PersonalNotification, error: unknown) {
  const detail = (error instanceof Error ? error.message : "Notification failed").slice(0, 500);
  if (n.attempts >= n.maxAttempts) {
    await client.query("UPDATE notifications SET status = 'exhausted', lease_until = NULL, last_attempt_at = now(), error_detail = $2 WHERE id = $1 AND status = 'sending'", [n.id, detail]);
    console.error(JSON.stringify({ event: "personal_notification_exhausted", notificationId: n.id, channel: n.channel, subscriberId: n.subscriberId, incidentId: n.incidentId, error: detail }));
    return;
  }
  const base = Math.min(900, 15 * 2 ** (n.attempts - 1));
  const delay = Math.round(base * (1 + Math.random() * 0.2));
  await client.query(
    "UPDATE notifications SET status = 'retrying', lease_until = NULL, last_attempt_at = now(), next_attempt_at = now() + ($2 * interval '1 second'), error_detail = $3 WHERE id = $1 AND status = 'sending'",
    [n.id, delay, detail],
  );
}

export async function processSubscriberNotifications(client: PoolClient, now: () => Date = () => new Date()): Promise<void> {
  const rows = await claimPersonal(client);
  if (rows.length === 0) return;
  const settings = await loadNotificationSettings(client);

  const sendable: PersonalNotification[] = [];
  for (const n of rows) {
    const reason = personalSkipReason(n, settings);
    if (reason) { await markPersonalSkipped(client, n.id, reason); continue; }
    const hold = quietHoldUntil(now(), n);
    if (hold) { await holdForQuietHours(client, n.id, hold); continue; }
    sendable.push(n);
  }

  const deadline = Date.now() + PASS_BUDGET_MS;
  let next = 0;
  const unstarted: string[] = [];
  await Promise.all(Array.from({ length: Math.min(SEND_CONCURRENCY, sendable.length) }, async () => {
    while (next < sendable.length) {
      const n = sendable[next++];
      if (Date.now() > deadline) { unstarted.push(n.id); continue; }
      try { await deliverPersonal(n, settings); await markPersonalSent(client, n.id); }
      catch (error) { await markPersonalFailed(client, n, error); }
    }
  }));
  if (unstarted.length > 0) {
    await client.query("UPDATE notifications SET status = 'pending', lease_until = NULL, attempts = GREATEST(attempts - 1, 0) WHERE id = ANY($1) AND status = 'sending'", [unstarted]);
  }
}

/** One call site in the worker cycle. Never throws: a problem with personal alerts (or the table not migrated yet) must
 * not fail the cycle that delivers the team alerts. */
export async function runSubscriberAlerts(client: PoolClient): Promise<void> {
  try {
    await fanOutSubscriberNotifications(client);
  } catch (error) {
    console.error(JSON.stringify({ event: "subscriber_fanout_error", error: error instanceof Error ? error.message : "Unknown error" }));
  }
  try {
    await processSubscriberNotifications(client);
  } catch (error) {
    console.error(JSON.stringify({ event: "subscriber_delivery_error", error: error instanceof Error ? error.message : "Unknown error" }));
  }
}
