import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { isUuid } from "@/lib/notification-channels";

export const runtime = "nodejs";

/** Issues a new secret for the schedule's iCal feed (the old link stops working). The token is returned once; only its hash is stored. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Schedule not found." }, { status: 404 });
  const token = createSecret();
  const r = await db.query("UPDATE on_call_schedules SET ical_token_hash = $2, updated_at = now() WHERE id = $1 RETURNING id", [id, hashSecret(token)]);
  if (r.rowCount === 0) return NextResponse.json({ error: "Schedule not found." }, { status: 404 });
  await logAudit({ actorId: admin.id, action: "on_call_schedule.ical_token_rotate", targetType: "on_call_schedule", targetId: id, detail: {} });
  return NextResponse.json({ icalToken: token });
}
