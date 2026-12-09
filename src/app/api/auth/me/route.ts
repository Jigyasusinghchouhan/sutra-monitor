import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

// Reachable while a password change is pending: the UI needs it to know it must redirect there.
export async function GET() {
  const authz = await authorize("session", { allowMustChange: true, allowMfaEnrollment: true });
  if ("error" in authz) return authz.error;
  return NextResponse.json({ admin: authz.admin });
}
