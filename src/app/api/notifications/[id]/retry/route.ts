import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Manual retry of a notification that was exhausted (or skipped because a channel wasn't set up). */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("incidents:manage"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invalid id." }, { status: 400 });

  const result = await db.query(
    `UPDATE notifications SET status = 'pending', attempts = 0, next_attempt_at = now(), lease_until = NULL, skip_reason = NULL
     WHERE id = $1 AND status IN ('exhausted', 'skipped', 'failed') AND channel <> 'dashboard' RETURNING incident_id`,
    [id],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Notification not found or not retryable." }, { status: 404 });
  await logAudit({ actorId: authz.admin.id, action: "notification.retry", targetType: "notification", targetId: id, detail: { incidentId: result.rows[0].incident_id } });
  return NextResponse.json({ queued: true });
}
