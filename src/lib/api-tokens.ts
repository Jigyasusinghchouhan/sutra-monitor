import { headers } from "next/headers";
import { db } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { parseBearerToken, hashToken, looksLikePersonalToken } from "@/lib/api-token-core";

export type TokenPrincipal = {
  admin: { id: string; email: string; role: string; mustChangePassword: boolean; mfaEnrollmentRequired: boolean };
  tokenId: string;
  scope: string;
};

/** The raw Authorization header of the current request, or null outside a request context. */
export async function currentAuthorizationHeader(): Promise<string | null> {
  try { return (await headers()).get("authorization"); } catch { return null; }
}

/**
 * Resolves a personal token to its owner. Requires: token not revoked, not expired, owner active.
 * Returns "none" when the request carries no personal token (so the caller falls back to the cookie session),
 * or "invalid" when one was presented but is not acceptable (the request must then be refused: never fall back).
 */
export async function resolveApiToken(): Promise<TokenPrincipal | "none" | "invalid"> {
  const header = await currentAuthorizationHeader();
  if (!looksLikePersonalToken(header)) return "none";
  const token = parseBearerToken(header);
  if (!token) return "invalid";
  const hash = hashToken(token);
  const r = await db.query(
    `SELECT t.id AS "tokenId", t.scope, t.admin_id, (t.last_used_at IS NULL OR t.last_used_at < now() - interval '1 minute') AS touch,
            a.id, a.email, a.role, a.must_change_password AS "mustChangePassword",
            (a.role = 'admin' AND COALESCE((SELECT value->>'enforceAdmins' FROM system_settings WHERE key = 'mfa_policy'), 'false') = 'true'
              AND NOT EXISTS (SELECT 1 FROM admin_mfa m WHERE m.admin_id = a.id AND m.enabled_at IS NOT NULL)) AS "mfaEnrollmentRequired"
     FROM api_tokens t JOIN admins a ON a.id = t.admin_id
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND a.is_active = true`,
    [hash],
  );
  const row = r.rows[0];
  if (!row) return "invalid";
  if (row.touch) {
    let ip: string | null = null;
    try { ip = (await headers()).get("x-real-ip"); } catch { /* no request context */ }
    void db.query("UPDATE api_tokens SET last_used_at = now(), last_used_ip = $2 WHERE id = $1", [row.tokenId, ip])
      .catch((e) => console.error("[api-tokens] last-used update failed", e instanceof Error ? e.message : e));
  }
  return {
    tokenId: row.tokenId,
    scope: row.scope,
    admin: { id: row.id, email: row.email, role: row.role, mustChangePassword: row.mustChangePassword, mfaEnrollmentRequired: row.mfaEnrollmentRequired },
  };
}

/** Audits a refused token use (bad/expired/revoked token, or scope too narrow). Never throws; never records the token. */
export async function auditTokenRefusal(reason: string, detail: Record<string, unknown> = {}) {
  let ip = "unknown";
  try { ip = (await headers()).get("x-real-ip") ?? "unknown"; } catch { /* no request context */ }
  if (!rateLimit(`pat-refusal:${ip}`, 10, 60_000).ok) return; // unauthenticated callers must not be able to flood the audit log
  await logAudit({ actorId: null, action: "api_token.refused", targetType: "api_token", detail: { reason, ...detail } })
    .catch((e) => console.error("[api-tokens] audit failed", e instanceof Error ? e.message : e));
}
