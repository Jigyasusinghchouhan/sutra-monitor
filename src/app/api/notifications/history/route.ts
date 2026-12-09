import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { describeCheck } from "@/lib/incident-list";
import { notificationStatus, NOTIFICATION_STATUS } from "@/lib/status";
import type { NotificationChannelStats, NotificationDto } from "@/lib/api-types";

export const runtime = "nodejs";

const CHANNEL_LABEL = { teams: "Microsoft Teams", smtp: "Email", power_automate: "Power Automate", slack: "Slack", teams_webhook: "Microsoft Teams (webhook)", pagerduty: "PagerDuty", webhook: "Signed webhook", google_chat: "Google Chat", email: "Email (recipient list)" } as const;
const TYPE_LABEL = { failure: "Incident opened", recovery: "Recovery", reminder: "Reminder", escalation: "Escalation", delivery_failure: "Delivery failure" } as const;

/** Delivery history (Teams / Email / Power Automate; the in-app dashboard rows are not deliveries). Newest first, max 500.
 * Optional filters: status (pending|sent|failed|retrying|skipped), channel, eventType, serverId. */
export async function GET(request: NextRequest) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const p = request.nextUrl.searchParams;
  const status = p.get("status"); const channel = p.get("channel"); const eventType = p.get("eventType"); const serverId = p.get("serverId");
  if (status && !(status in NOTIFICATION_STATUS)) return fail("status must be pending, sent, failed, retrying or skipped.");
  if (channel && !(channel in CHANNEL_LABEL)) return fail("channel must be teams, smtp, power_automate, slack, teams_webhook, pagerduty, webhook, google_chat or email.");
  if (eventType && !(eventType in TYPE_LABEL)) return fail("eventType is not valid.");
  if (serverId && !/^[0-9a-f-]{36}$/i.test(serverId)) return fail("serverId must be a UUID.");

  const result = await db.query(`
    SELECT n.id, n.channel, n.event_type AS "eventType", n.status, n.attempts, n.created_at AS "createdAt", n.sent_at AS "sentAt",
           n.next_attempt_at AS "nextAttemptAt", n.skip_reason AS "skipReason", n.error_detail AS "errorDetail",
           i.id AS "incidentId", i.severity, c.name AS "checkName", c.check_type AS "checkType",
           c.config - ARRAY['authPasswordCiphertext', 'authPassword', 'headers', 'body', 'authUsername'] AS config,
           (SELECT d.image FROM server_docker_containers d WHERE d.server_id = c.server_id AND c.check_type = 'docker_container' AND d.name = c.config->>'container' LIMIT 1) AS image,
           s.id AS "serverId", s.display_name AS "serverName", s.environment
    FROM notifications n
    JOIN incidents i ON i.id = n.incident_id
    JOIN checks c ON c.id = i.check_id
    LEFT JOIN servers s ON s.id = c.server_id
    WHERE n.channel NOT IN ('dashboard', 'email_user', 'teams_user') AND ($1::text IS NULL OR n.channel = $1) AND ($2::text IS NULL OR n.event_type = $2) AND ($3::uuid IS NULL OR s.id = $3)
    ORDER BY n.created_at DESC LIMIT 2000`, [channel || null, eventType || null, serverId || null]);

  const notifications: NotificationDto[] = (result.rows as Array<Record<string, unknown>>).map((r) => ({
    id: r.id as string, incidentId: r.incidentId as string, serverId: (r.serverId as string | null) ?? null, serverName: (r.serverName as string | null) ?? null, environment: (r.environment as NotificationDto["environment"]) ?? null,
    channel: r.channel as NotificationDto["channel"], channelLabel: CHANNEL_LABEL[r.channel as keyof typeof CHANNEL_LABEL],
    eventType: r.eventType as NotificationDto["eventType"], typeLabel: TYPE_LABEL[r.eventType as keyof typeof TYPE_LABEL],
    incidentTitle: describeCheck(r.checkType as string, r.checkName as string, r.config as Record<string, unknown>, r.image as string | null).title,
    severity: r.severity as NotificationDto["severity"], status: notificationStatus(r.status as string), retryCount: Math.max(Number(r.attempts) - 1, 0),
    createdAt: r.createdAt as string, sentAt: r.sentAt as string | null, nextAttemptAt: ["pending", "retrying"].includes(r.status as string) ? (r.nextAttemptAt as string | null) : null,
    error: r.errorDetail as string | null, skipReason: r.skipReason as string | null,
  })).filter((n) => !status || n.status === status).slice(0, 500);

  const stats = await db.query(`
    SELECT channel, count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status IN ('pending', 'retrying', 'sending'))::int AS pending,
           count(*) FILTER (WHERE status IN ('exhausted', 'failed'))::int AS failed, count(*) FILTER (WHERE status = 'skipped')::int AS skipped, max(sent_at) AS "lastSentAt"
    FROM notifications WHERE channel NOT IN ('dashboard', 'email_user', 'teams_user') AND created_at > now() - interval '30 days' GROUP BY channel ORDER BY channel`);
  return ok({ notifications, channels: stats.rows as NotificationChannelStats[] });
}
