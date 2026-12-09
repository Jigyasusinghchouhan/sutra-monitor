import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isLoginRateLimited, recordLoginAttempt, sessionCookie, sessionCookieOptions, startSession } from "@/lib/auth";
import { clientIp } from "@/lib/rate-limit";
import { logAudit } from "@/lib/audit";
import { completePending, hashToken, MFA_PENDING_COOKIE } from "@/lib/mfa";

export const runtime = "nodejs";

/** Login step 2: the mfa_pending cookie (from /api/auth/login) + a TOTP or recovery code -> a real session. */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const code = typeof body?.code === "string" ? body.code.slice(0, 32) : "";
  const token = request.cookies.get(MFA_PENDING_COOKIE)?.value;
  const ip = clientIp(request);
  if (!token || !code) return NextResponse.json({ error: "Sign in again.", code: "MFA_EXPIRED" }, { status: 401 });

  const pending = await db.query("SELECT a.id, a.email, a.role, a.must_change_password AS \"mustChangePassword\", a.is_active FROM admin_mfa_pending p JOIN admins a ON a.id = p.admin_id WHERE p.token_hash = $1 AND p.expires_at > now()", [hashToken(token)]);
  const admin = pending.rows[0];
  if (!admin || !admin.is_active) return NextResponse.json({ error: "Sign in again.", code: "MFA_EXPIRED" }, { status: 401 });

  if (await isLoginRateLimited(admin.email, ip)) {
    return NextResponse.json({ error: "Too many failed attempts. Try again in 15 minutes." }, { status: 429, headers: { "Retry-After": "900" } });
  }

  const result = await completePending(token, code);
  if (!result.ok) {
    await recordLoginAttempt(admin.email, false, ip);
    await logAudit({ actorId: admin.id, action: "auth.mfa_failed", targetType: "admin", targetId: admin.id, detail: { reason: result.reason } }).catch(() => undefined);
    const response = NextResponse.json({ error: result.reason === "locked" ? "Too many wrong codes. Sign in again." : "Invalid code.", code: result.reason === "invalid" ? "MFA_INVALID" : "MFA_EXPIRED" }, { status: 401 });
    if (result.reason !== "invalid") response.cookies.delete({ name: MFA_PENDING_COOKIE, path: "/api/auth" });
    return response;
  }

  await recordLoginAttempt(admin.email, true, ip);
  const session = await startSession(admin.id);
  await logAudit({ actorId: admin.id, action: "auth.login", targetType: "admin", targetId: admin.id, detail: { mfa: result.method } });
  const response = NextResponse.json({ admin: { id: admin.id, email: admin.email, role: admin.role, mustChangePassword: admin.mustChangePassword } });
  response.cookies.set(sessionCookie, session.token, sessionCookieOptions(session.maxAgeSeconds));
  response.cookies.delete({ name: MFA_PENDING_COOKIE, path: "/api/auth" });
  return response;
}
