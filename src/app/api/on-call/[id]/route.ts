import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { isUuid } from "@/lib/notification-channels";
import { validateScheduleInput } from "../../../../../apps/worker/src/on-call-rotation";

export const runtime = "nodejs";

/** Replaces the whole schedule definition (name, rotation, timezone, handoff, participant order). Overrides and the iCal token are kept. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Schedule not found." }, { status: 404 });
  const parsed = validateScheduleInput(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const v = parsed.value;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const u = await client.query(
      `UPDATE on_call_schedules SET name = $2, timezone = $3, rotation = $4, handoff_time = $5, handoff_weekday = $6, anchor_date = $7, updated_at = now() WHERE id = $1 RETURNING id`,
      [id, v.name, v.timezone, v.rotation, v.handoffTime, v.handoffWeekday, v.anchorDate]);
    if (u.rowCount === 0) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Schedule not found." }, { status: 404 }); }
    await client.query("DELETE FROM on_call_participants WHERE schedule_id = $1", [id]);
    for (const [i, adminId] of v.participants.entries()) await client.query("INSERT INTO on_call_participants (schedule_id, position, admin_id) VALUES ($1, $2, $3)", [id, i + 1, adminId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const code = (error as { code?: string }).code;
    if (code === "23505") return NextResponse.json({ error: "A schedule with that name already exists." }, { status: 409 });
    if (code === "23503") return NextResponse.json({ error: "A participant no longer exists." }, { status: 400 });
    throw error;
  } finally { client.release(); }
  await logAudit({ actorId: admin.id, action: "on_call_schedule.update", targetType: "on_call_schedule", targetId: id, detail: { name: v.name, rotation: v.rotation, participants: v.participants.length } });
  return NextResponse.json({ updated: true });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Schedule not found." }, { status: 404 });
  const r = await db.query("DELETE FROM on_call_schedules WHERE id = $1 RETURNING name", [id]);
  if (r.rowCount === 0) return NextResponse.json({ error: "Schedule not found." }, { status: 404 });
  await logAudit({ actorId: admin.id, action: "on_call_schedule.delete", targetType: "on_call_schedule", targetId: id, detail: { name: r.rows[0].name } });
  return NextResponse.json({ deleted: true });
}
