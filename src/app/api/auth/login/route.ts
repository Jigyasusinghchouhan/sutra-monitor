import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { burnPasswordCheck, isLoginRateLimited, recordLoginAttempt, sessionCookie, sessionCookieOptions, startSession, verifyPassword } from "@/lib/auth";
import { clientIp } from "@/lib/rate-limit";
import { logAudit } from "@/lib/audit";
import { mustUseSso } from "@/lib/sso-policy";
import { createPending, hasMfa, MFA_PENDING_COOKIE } from "@/lib/mfa";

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

  // A password-only success must not reset the throttle for enrolled admins (second step does that); recorded as a failure until then.
  const enrolled = valid && (await hasMfa(admin.id));
  await recordLoginAttempt(email, valid && !enrolled, ip);
  if (!valid) {
    await logAudit({ actorId: null, action: "auth.login_failed", targetType: "admin", detail: { email: /^[^\s@<>]+@[^\s@<>]+$/.test(email) ? email.slice(0, 120) : "[not an email]", knownUser: Boolean(admin) } }).catch(() => undefined);
    return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
  }

  // "Enforce SSO": a correct password is still refused for accounts that must sign in through the identity provider.
  if (await mustUseSso(admin.id, admin.role)) {
    await logAudit({ actorId: admin.id, action: "auth.password_login_refused_sso", targetType: "admin", targetId: admin.id }).catch(() => undefined);
    return NextResponse.json({ error: "Your organization requires single sign-on. Use the SSO button.", code: "SSO_REQUIRED" }, { status: 403 });
  }

  // Second factor: enrolled admins never get a session from the password alone.
  if (enrolled) {
    const pending = await createPending(admin.id);
    await logAudit({ actorId: admin.id, action: "auth.login_mfa_challenge", targetType: "admin", targetId: admin.id }).catch(() => undefined);
    const challenge = NextResponse.json({ mfaRequired: true });
    challenge.cookies.set(MFA_PENDING_COOKIE, pending.token, { ...sessionCookieOptions(pending.maxAgeSeconds), path: "/api/auth" });
    return challenge;
  }
  const session = await startSession(admin.id);
  await logAudit({ actorId: admin.id, action: "auth.login", targetType: "admin", targetId: admin.id }).catch(() => undefined);
  const response = NextResponse.json({ admin: { id: admin.id, email: admin.email, role: admin.role, mustChangePassword: admin.mustChangePassword } });
  response.cookies.set(sessionCookie, session.token, sessionCookieOptions(session.maxAgeSeconds));
  return response;
}
