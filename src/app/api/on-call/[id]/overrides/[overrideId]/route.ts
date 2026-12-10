import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { isUuid } from "@/lib/notification-channels";

export const runtime = "nodejs";

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string; overrideId: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id, overrideId } = await params;
  if (!isUuid(id) || !isUuid(overrideId)) return NextResponse.json({ error: "Override not found." }, { status: 404 });
  const r = await db.query("DELETE FROM on_call_overrides WHERE id = $1 AND schedule_id = $2 RETURNING admin_id, starts_at, ends_at", [overrideId, id]);
  if (r.rowCount === 0) return NextResponse.json({ error: "Override not found." }, { status: 404 });
  await logAudit({ actorId: admin.id, action: "on_call_override.delete", targetType: "on_call_schedule", targetId: id, detail: { overrideId, userId: r.rows[0].admin_id } });
  return NextResponse.json({ deleted: true });
}
