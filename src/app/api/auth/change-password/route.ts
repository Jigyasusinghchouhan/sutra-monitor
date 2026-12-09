import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword, sessionCookie, sessionCookieOptions, startSession, verifyPassword } from "@/lib/auth";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const authz = await authorize("session", { allowMustChange: true }); if ("error" in authz) return authz.error;
  const admin = authz.admin;

  const body = await request.json().catch(() => null);
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";
  if (newPassword.length > 256) return NextResponse.json({ error: "Password is too long." }, { status: 400 });
  if (newPassword.length < 12) return NextResponse.json({ error: "New password must be at least 12 characters." }, { status: 400 });
  if (newPassword === currentPassword) return NextResponse.json({ error: "New password must differ from the current one." }, { status: 400 });

  const result = await db.query("SELECT password_hash FROM admins WHERE id = $1", [admin.id]);
  if (result.rowCount !== 1 || !(await verifyPassword(currentPassword, result.rows[0].password_hash))) {
    return NextResponse.json({ error: "Current password is incorrect." }, { status: 401 });
  }

  const newHash = await hashPassword(newPassword);
  await db.query("UPDATE admins SET password_hash = $2, must_change_password = false, updated_at = now() WHERE id = $1", [admin.id, newHash]);

  // Changing a password invalidates every existing session, including this one, then issues a fresh one for this device.
  await db.query("DELETE FROM admin_sessions WHERE admin_id = $1", [admin.id]);
  const session = await startSession(admin.id);
  await logAudit({ actorId: admin.id, action: "auth.password_changed", targetType: "admin", targetId: admin.id, detail: { sessionsRevoked: true } });

  const response = NextResponse.json({ changed: true });
  response.cookies.set(sessionCookie, session.token, sessionCookieOptions(session.maxAgeSeconds));
  return response;
}
