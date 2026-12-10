import { NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { shareKey, signShareToken } from "@/lib/dashboard-token";

export const runtime = "nodejs";

/**
 * Signed read-only link (no login needed to view). Owner only.
 *   POST   /api/dashboards/[id]/share → { token }  creates the link; calling again ROTATES it (the old link stops working)
 *   DELETE /api/dashboards/[id]/share → { revoked: true }
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Dashboard not found.", 404);
  const nonce = randomBytes(16).toString("hex");
  const r = await db.query("UPDATE dashboards SET share_nonce = $3 WHERE id = $1 AND owner_id = $2 RETURNING name", [id, authz.admin.id, nonce]);
  if (r.rowCount !== 1) return fail("Dashboard not found.", 404);
  await logAudit({ actorId: authz.admin.id, action: "dashboard.share_link_create", targetType: "dashboard", targetId: id, detail: { name: r.rows[0].name } });
  return ok({ token: signShareToken(id, nonce, shareKey()) });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Dashboard not found.", 404);
  const r = await db.query("UPDATE dashboards SET share_nonce = NULL WHERE id = $1 AND owner_id = $2 RETURNING name", [id, authz.admin.id]);
  if (r.rowCount !== 1) return fail("Dashboard not found.", 404);
  await logAudit({ actorId: authz.admin.id, action: "dashboard.share_link_revoke", targetType: "dashboard", targetId: id, detail: { name: r.rows[0].name } });
  return ok({ revoked: true });
}
