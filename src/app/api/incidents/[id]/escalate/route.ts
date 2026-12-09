import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

/** Manual escalation QUEUES an escalation notification; the worker delivers it (SSRF-guarded, with
 * retries/backoff) and sets incidents.escalated_at only once it is really delivered. The caller is
 * told it is queued, never that it was sent. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("incidents:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;

  const incident = await db.query("SELECT id FROM incidents WHERE id = $1 AND status IN ('open', 'acknowledged')", [id]);
  if (incident.rowCount !== 1) return NextResponse.json({ error: "Incident not found or already closed." }, { status: 404 });

  const settings = await db.query("SELECT escalation_teams_webhook_ciphertext IS NOT NULL AS configured FROM notification_settings WHERE id = true");
  if (!settings.rows[0]?.configured) return NextResponse.json({ error: "No escalation webhook configured. Add one in Settings → Notifications." }, { status: 400 });

  await db.query(
    `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, message) VALUES ($1, 'teams', 'escalation', $2, 'manual')
     ON CONFLICT (idempotency_key) DO UPDATE SET message = 'manual', status = 'pending', attempts = 0, next_attempt_at = now(), lease_until = NULL, skip_reason = NULL, error_detail = NULL
     WHERE notifications.status <> 'sending'`,
    [id, `teams:escalation:${id}`],
  );
  await logAudit({ actorId: admin.id, action: "incident.escalate", targetType: "incident", targetId: id, detail: { manual: true } });
  return NextResponse.json({ queued: true });
}
