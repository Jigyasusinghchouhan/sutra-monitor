import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

/** Incident response: cut an agent off NOW (leaked/compromised credential) without deleting the server or its
 * history. The host must be re-enrolled with a fresh token afterwards. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("servers:write"); if ("error" in authz) return authz.error;
  const { id } = await params;
  const revoked = await db.query("UPDATE agent_credentials SET revoked_at = now() WHERE server_id = $1 AND revoked_at IS NULL RETURNING id", [id]);
  await db.query("UPDATE enrollment_tokens SET used_at = COALESCE(used_at, now()) WHERE used_by_server = $1 AND used_at IS NULL", [id]);
  await logAudit({ actorId: authz.admin.id, action: "server.credentials_revoked", targetType: "server", targetId: id, detail: { credentials: revoked.rowCount } });
  return NextResponse.json({ revoked: revoked.rowCount });
}
