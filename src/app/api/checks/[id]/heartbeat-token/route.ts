import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { createSecret, hashSecret } from "@/lib/agent-crypto";

export const runtime = "nodejs";

/** Issues a NEW ping token for a heartbeat check (the old URL stops working immediately). The token is shown once. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("checks:write"); if ("error" in authz) return authz.error;
  const { id } = await params;
  const token = createSecret();
  const result = await db.query(
    `UPDATE checks SET heartbeat_token_hash = $2 WHERE id = $1 AND check_type = 'heartbeat' AND archived_at IS NULL RETURNING id, name`,
    [id, hashSecret(token)],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Heartbeat check not found." }, { status: 404 });
  await logAudit({ actorId: authz.admin.id, action: "check.heartbeat_token.rotate", targetType: "check", targetId: id, detail: { name: result.rows[0].name } });
  return NextResponse.json({ heartbeatToken: token });
}
