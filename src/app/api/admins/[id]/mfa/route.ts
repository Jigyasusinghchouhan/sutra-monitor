import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { resetMfa } from "@/lib/mfa";

export const runtime = "nodejs";

/** Admin resets another user's MFA (lost device). Revokes their sessions; they re-enroll at next login if enforcement is on. */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("users:manage"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid user id." }, { status: 400 });
  const target = await db.query("SELECT email FROM admins WHERE id = $1", [id]);
  if (target.rowCount !== 1) return NextResponse.json({ error: "User not found." }, { status: 404 });
  await resetMfa(id);
  await db.query("DELETE FROM admin_sessions WHERE admin_id = $1", [id]);
  await logAudit({ actorId: authz.admin.id, action: "mfa.reset_by_admin", targetType: "admin", targetId: id, detail: { email: target.rows[0].email } });
  return NextResponse.json({ reset: true });
}
