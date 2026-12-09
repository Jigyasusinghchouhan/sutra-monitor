import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

/** Alert grouping window in seconds (0 = off). Separate from /api/notifications/settings, whose PUT rewrites every field. */
export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const result = await db.query("SELECT group_window_seconds AS \"groupWindowSeconds\" FROM notification_settings WHERE id = true");
  return NextResponse.json({ groupWindowSeconds: result.rows[0]?.groupWindowSeconds ?? 0 });
}

export async function PUT(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const body = await request.json().catch(() => null);
  const seconds = Number(body?.groupWindowSeconds);
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) return NextResponse.json({ error: "Grouping window must be a whole number of seconds between 0 and 3600." }, { status: 400 });
  // The settings row may not exist yet on a fresh install: create it with defaults.
  await db.query(
    `INSERT INTO notification_settings (id, group_window_seconds, updated_by) VALUES (true, $1, $2)
     ON CONFLICT (id) DO UPDATE SET group_window_seconds = $1, updated_by = $2, updated_at = now()`, [seconds, admin.id]);
  await logAudit({ actorId: admin.id, action: "notification_grouping.update", targetType: "notification_settings", detail: { groupWindowSeconds: seconds } });
  return NextResponse.json({ groupWindowSeconds: seconds });
}
