import { db } from "@/lib/db";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";

export const runtime = "nodejs";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("servers:write"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const token = createSecret();
  const result = await db.query(
    `INSERT INTO enrollment_tokens (token_hash, expires_at, used_by_server)
     SELECT $1, now() + interval '15 minutes', id
     FROM servers
     WHERE id = $2 AND revoked_at IS NULL AND status IN ('pending', 'active', 'stale')
     RETURNING id, expires_at`,
    [hashSecret(token), id],
  );

  if (result.rowCount !== 1) return fail("Server not found.", 404);

  await logAudit({ actorId: authz.admin.id, action: "server.enrollment_token", targetType: "server", targetId: id, detail: { reenroll: true } });
  // `serverId` is kept next to the contract's { token, expiresAt } for older callers.
  return ok({ serverId: id, token, expiresAt: result.rows[0].expires_at }, { status: 201 });
}
