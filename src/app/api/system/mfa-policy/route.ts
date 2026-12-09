import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { getMfaPolicy, hasMfa } from "@/lib/mfa";
import { putSetting } from "@/lib/system-settings";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  return NextResponse.json(await getMfaPolicy());
}

/** Turn "MFA required for admins" on/off. Turning it on requires the caller to be enrolled first (no self-lockout). Default is off. */
export async function PUT(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  if (typeof body?.enforceAdmins !== "boolean") return NextResponse.json({ error: "enforceAdmins (boolean) is required." }, { status: 400 });
  if (body.enforceAdmins && !(await hasMfa(authz.admin.id))) {
    return NextResponse.json({ error: "Enroll your own two-factor authentication (Profile) before enforcing it, so you do not lock yourself out." }, { status: 409 });
  }
  await putSetting("mfa_policy", { enforceAdmins: body.enforceAdmins }, authz.admin.id);
  await logAudit({ actorId: authz.admin.id, action: "system.mfa_policy_changed", targetType: "system", detail: { enforceAdmins: body.enforceAdmins } });
  return NextResponse.json({ enforceAdmins: body.enforceAdmins });
}
