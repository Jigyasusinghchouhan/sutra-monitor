import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

export async function PATCH(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("maintenance:write"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  const result = await db.query(
    `UPDATE maintenance_windows SET ended_at = now() WHERE id = $1 AND ended_at IS NULL RETURNING id`,
    [id],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Maintenance window not found or already ended." }, { status: 404 });
  await logAudit({ actorId: admin.id, action: "maintenance.end", targetType: "maintenance_window", targetId: id });
  return NextResponse.json({ ended: true });
}
