import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

/** Revokes one of the caller's OWN tokens (immediately effective). */
export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const authz = await authorize("session"); if ("error" in authz) return authz.error;
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Token not found." }, { status: 404 });
  const r = await db.query(
    `UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND admin_id = $2 AND revoked_at IS NULL RETURNING name, token_prefix AS prefix`,
    [id, authz.admin.id],
  );
  if (!r.rows[0]) return NextResponse.json({ error: "Token not found or already revoked." }, { status: 404 });
  await logAudit({ actorId: authz.admin.id, action: "api_token.revoke", targetType: "api_token", targetId: id, detail: { name: r.rows[0].name, prefix: r.rows[0].prefix } });
  return NextResponse.json({ ok: true });
}
