import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize, roleHas } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { verifyPassword } from "@/lib/auth";
import { activateEnrollment, beginEnrollment, getMfaPolicy, mfaStatus, resetMfa } from "@/lib/mfa";
import { otpauthUri } from "@/lib/totp";
import { otpauthQrSvg } from "@/lib/mfa-qr";

export const runtime = "nodejs";
// "admin" role check via the permission table, not by inspecting the role in the route.
const isAdminRole = (role: string) => roleHas(role, "users:manage");
const OPTS = { allowMfaEnrollment: true } as const; // must work while enrollment is mandatory but not yet done

/** The caller's own MFA state. */
export async function GET() {
  const authz = await authorize("session", OPTS); if ("error" in authz) return authz.error;
  const [status, policy] = await Promise.all([mfaStatus(authz.admin.id), getMfaPolicy()]);
  return NextResponse.json({ ...status, enforcedForAdmins: policy.enforceAdmins, role: authz.admin.role });
}

/** Start enrollment: returns the secret + otpauth URI (shown once for QR/manual entry). Not active until PUT confirms a code. */
export async function POST() {
  const authz = await authorize("session", OPTS); if ("error" in authz) return authz.error;
  if (!isAdminRole(authz.admin.role)) return NextResponse.json({ error: "MFA is available to administrators." }, { status: 403 });
  const secret = await beginEnrollment(authz.admin.id);
  if (!secret) return NextResponse.json({ error: "MFA is already enabled. Disable it first to re-enroll." }, { status: 409 });
  await logAudit({ actorId: authz.admin.id, action: "mfa.enroll_started", targetType: "admin", targetId: authz.admin.id });
  const uri = otpauthUri(secret, authz.admin.email);
  let qrSvg: string;
  try { qrSvg = await otpauthQrSvg(uri); } catch (e) {
    console.error("[mfa] QR generation failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Could not generate the QR code. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ secret, otpauthUri: uri, qrSvg });
}

/** Activate with one valid code; returns the 10 single-use recovery codes (shown once). */
export async function PUT(request: NextRequest) {
  const authz = await authorize("session", OPTS); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  const codes = await activateEnrollment(authz.admin.id, code);
  if (!codes) {
    await logAudit({ actorId: authz.admin.id, action: "mfa.activate_failed", targetType: "admin", targetId: authz.admin.id });
    return NextResponse.json({ error: "That code is not valid. Check the app and try again." }, { status: 400 });
  }
  await logAudit({ actorId: authz.admin.id, action: "mfa.enabled", targetType: "admin", targetId: authz.admin.id });
  return NextResponse.json({ enabled: true, recoveryCodes: codes });
}

/** Disable own MFA (password required). Refused while enforcement is on: it would just force re-enrollment, and a reset is the admin path. */
export async function DELETE(request: NextRequest) {
  const authz = await authorize("session", OPTS); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  const password = typeof body?.password === "string" ? body.password : "";
  const row = await db.query("SELECT password_hash FROM admins WHERE id = $1", [authz.admin.id]);
  if (!row.rows[0] || !(await verifyPassword(password, row.rows[0].password_hash))) return NextResponse.json({ error: "Password is incorrect." }, { status: 401 });
  if (isAdminRole(authz.admin.role) && (await getMfaPolicy()).enforceAdmins) {
    return NextResponse.json({ error: "MFA is required for administrators and cannot be turned off while enforcement is on." }, { status: 409 });
  }
  await resetMfa(authz.admin.id);
  await logAudit({ actorId: authz.admin.id, action: "mfa.disabled", targetType: "admin", targetId: authz.admin.id });
  return NextResponse.json({ enabled: false });
}
