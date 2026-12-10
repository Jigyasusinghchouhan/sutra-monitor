import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize, roleHas } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { generateToken, MAX_TOKENS_PER_ADMIN, validateTokenInput } from "@/lib/api-token-core";

export const runtime = "nodejs";

/** The caller's own personal API tokens (never the secret, only a short prefix to recognise it). */
export async function GET() {
  const authz = await authorize("session"); if ("error" in authz) return authz.error;
  const r = await db.query(
    `SELECT id, name, token_prefix AS "prefix", scope, expires_at AS "expiresAt", last_used_at AS "lastUsedAt", last_used_ip AS "lastUsedIp",
            revoked_at AS "revokedAt", created_at AS "createdAt"
     FROM api_tokens WHERE admin_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [authz.admin.id],
  );
  return NextResponse.json({ tokens: r.rows });
}

/** Creates a token. The plaintext is returned ONCE in this response and cannot be retrieved again. */
export async function POST(request: NextRequest) {
  const authz = await authorize("session"); if ("error" in authz) return authz.error;
  if (!roleHas(authz.admin.role, "monitoring:read")) return NextResponse.json({ error: "API tokens are not available for this account type." }, { status: 403 });
  const input = validateTokenInput(await request.json().catch(() => null));
  if (!input.ok) return NextResponse.json({ error: input.error }, { status: 400 });

  const active = await db.query(`SELECT count(*)::int AS n FROM api_tokens WHERE admin_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`, [authz.admin.id]);
  if (active.rows[0].n >= MAX_TOKENS_PER_ADMIN) return NextResponse.json({ error: `You already have ${MAX_TOKENS_PER_ADMIN} active tokens. Revoke one first.` }, { status: 409 });

  const { token, hash, prefix } = generateToken();
  const { name, scope, expiresInDays } = input.value;
  const r = await db.query(
    `INSERT INTO api_tokens (admin_id, name, token_hash, token_prefix, scope, expires_at)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::int IS NULL THEN NULL ELSE now() + make_interval(days => $6::int) END)
     RETURNING id, expires_at AS "expiresAt", created_at AS "createdAt"`,
    [authz.admin.id, name, hash, prefix, scope, expiresInDays],
  );
  await logAudit({ actorId: authz.admin.id, action: "api_token.create", targetType: "api_token", targetId: r.rows[0].id, detail: { name, scope, prefix, expiresInDays } });
  return NextResponse.json({ token, id: r.rows[0].id, name, prefix, scope, expiresAt: r.rows[0].expiresAt, createdAt: r.rows[0].createdAt }, { status: 201 });
}
