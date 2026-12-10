import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

/** Active users that can be put on a rotation. */
export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const r = await db.query("SELECT id, email FROM admins WHERE is_active = true AND role IN ('admin', 'viewer') ORDER BY email");
  return NextResponse.json({ people: r.rows });
}
