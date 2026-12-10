import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { isUuid } from "@/lib/notification-channels";
import { validateOverrideInput } from "../../../../../../apps/worker/src/on-call-rotation";

export const runtime = "nodejs";

/** Swap / vacation cover: the chosen person is on call instead of the rotation between startsAt and endsAt. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Schedule not found." }, { status: 404 });
  const parsed = validateOverrideInput(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const v = parsed.value;
  try {
    const r = await db.query(
      `INSERT INTO on_call_overrides (schedule_id, admin_id, starts_at, ends_at, reason, created_by)
       SELECT s.id, a.id, $3, $4, $5, $6 FROM on_call_schedules s JOIN admins a ON a.id = $2 AND a.is_active = true WHERE s.id = $1 RETURNING id`,
      [id, v.userId, v.startsAt, v.endsAt, v.reason, admin.id]);
    if (r.rowCount === 0) return NextResponse.json({ error: "Schedule or person not found." }, { status: 404 });
    await logAudit({ actorId: admin.id, action: "on_call_override.create", targetType: "on_call_schedule", targetId: id, detail: { overrideId: r.rows[0].id, userId: v.userId, startsAt: v.startsAt.toISOString(), endsAt: v.endsAt.toISOString(), reason: v.reason } });
    return NextResponse.json({ id: r.rows[0].id }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code === "23503") return NextResponse.json({ error: "Schedule or person not found." }, { status: 404 });
    throw error;
  }
}
