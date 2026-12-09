import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { burnPasswordCheck, isLoginRateLimited, recordLoginAttempt, sessionCookie, sessionCookieOptions, startSession, verifyPassword } from "@/lib/auth";
import { clientIp } from "@/lib/rate-limit";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
  const password = typeof body?.password === "string" ? body.password.slice(0, 1024) : "";
  const ip = clientIp(request);

  if (!email || !password) return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });

  if (await isLoginRateLimited(email, ip)) {
    return NextResponse.json({ error: "Too many failed attempts. Try again in 15 minutes." }, { status: 429, headers: { "Retry-After": "900" } });
  }

  const result = await db.query("SELECT id, email, password_hash, role, is_active, must_change_password AS \"mustChangePassword\" FROM admins WHERE email = $1", [email]);
  const admin = result.rows[0];
  if (!admin || !admin.is_active) await burnPasswordCheck(password); // same work for unknown, disabled and valid accounts
  const valid = Boolean(admin) && admin.is_active && (await verifyPassword(password, admin.password_hash));

  await recordLoginAttempt(email, valid, ip);
  if (!valid) {
    await logAudit({ actorId: null, action: "auth.login_failed", targetType: "admin", detail: { email: /^[^\s@<>]+@[^\s@<>]+$/.test(email) ? email.slice(0, 120) : "[not an email]", knownUser: Boolean(admin) } }).catch(() => undefined);
    return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
  }

  const session = await startSession(admin.id);
  await logAudit({ actorId: admin.id, action: "auth.login", targetType: "admin", targetId: admin.id }).catch(() => undefined);
  const response = NextResponse.json({ admin: { id: admin.id, email: admin.email, role: admin.role, mustChangePassword: admin.mustChangePassword } });
  response.cookies.set(sessionCookie, session.token, sessionCookieOptions(session.maxAgeSeconds));
  return response;
}
