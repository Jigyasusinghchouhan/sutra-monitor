import { db } from "@/lib/db";
import { hashSecret } from "@/lib/agent-crypto";

/** Credential presented by an agent, or "" when absent. */
export function bearerCredential(request: Request): string {
  const authorization = request.headers.get("authorization") ?? "";
  return authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
}

/**
 * The ONE place an agent's bearer credential is resolved to a server. A credential only counts while it is
 * not revoked, not expired AND its server has not been revoked — so removing a server in the dashboard
 * cuts off its agent everywhere (results, checks, commands, logs), not just on the heartbeat route.
 */
export async function resolveAgentServerId(request: Request): Promise<string | null> {
  const credential = bearerCredential(request);
  if (!credential) return null;
  const result = await db.query(
    `SELECT ac.server_id AS "serverId"
     FROM agent_credentials ac JOIN servers s ON s.id = ac.server_id
     WHERE ac.credential_hash = $1 AND ac.revoked_at IS NULL AND (ac.expires_at IS NULL OR ac.expires_at > now()) AND s.revoked_at IS NULL`,
    [hashSecret(credential)],
  );
  return result.rows[0]?.serverId ?? null;
}
