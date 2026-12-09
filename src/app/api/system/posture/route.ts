import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { getSetting } from "@/lib/system-settings";
import { getMfaPolicy } from "@/lib/mfa";

export const runtime = "nodejs";

/** Operational-safety posture for the admin System page: dead-man's switch, key escrow, MFA policy. */
export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const [escrow, mfa] = await Promise.all([getSetting<{ acknowledged?: boolean; acknowledgedAt?: string; acknowledgedBy?: string; note?: string }>("key_escrow"), getMfaPolicy()]);
  const production = process.env.NODE_ENV === "production";
  return NextResponse.json({
    production,
    deadman: { configured: Boolean(process.env.MONITOR_DEADMAN_URL), required: production },
    keyEscrow: { acknowledged: escrow?.value.acknowledged === true, acknowledgedAt: escrow?.value.acknowledgedAt ?? null, acknowledgedBy: escrow?.value.acknowledgedBy ?? null, note: escrow?.value.note ?? "" },
    mfa: { enforceAdmins: mfa.enforceAdmins },
  });
}
