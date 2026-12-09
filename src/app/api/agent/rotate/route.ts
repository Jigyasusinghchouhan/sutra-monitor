import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { bearerCredential } from "@/lib/agent-auth";
import { createSecret, hashSecret } from "@/lib/agent-crypto";

export const runtime = "nodejs";

const CREDENTIAL_LIFETIME_DAYS = Number(process.env.MONITOR_AGENT_CREDENTIAL_DAYS ?? 180);
const ROTATE_WINDOW_DAYS = 30;     // an agent may rotate once its credential expires within this window (or never expires)
const OLD_CREDENTIAL_GRACE_HOURS = 24; // the previous credential keeps working this long, so a lost response cannot lock the agent out

/** An agent exchanges its current credential for a fresh one with a new expiry. Credentials therefore stay
 * short-lived and any leaked one ages out on its own; an admin can still revoke at any time. */
export async function POST(request: NextRequest) {
  const credential = bearerCredential(request);
  if (!credential) return NextResponse.json({ error: "Bearer credential is required." }, { status: 401 });
  const currentHash = hashSecret(credential);

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query(
      `SELECT ac.id, ac.server_id AS "serverId", ac.expires_at AS "expiresAt"
       FROM agent_credentials ac JOIN servers s ON s.id = ac.server_id
       WHERE ac.credential_hash = $1 AND ac.revoked_at IS NULL AND (ac.expires_at IS NULL OR ac.expires_at > now()) AND s.revoked_at IS NULL
       FOR UPDATE OF ac`,
      [currentHash],
    );
    if (current.rowCount !== 1) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Credential is invalid, revoked, or expired." }, { status: 401 }); }
    const { id, serverId, expiresAt } = current.rows[0] as { id: string; serverId: string; expiresAt: Date | null };

    // A credential already inside its post-rotation grace window has been superseded: it may not mint more siblings.
    if (expiresAt && expiresAt.getTime() - Date.now() <= (OLD_CREDENTIAL_GRACE_HOURS + 1) * 3600_000) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Credential has been superseded." }, { status: 409 });
    }
    if (expiresAt && expiresAt.getTime() - Date.now() > ROTATE_WINDOW_DAYS * 86400_000) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Credential is not due for rotation yet.", expiresAt }, { status: 409 });
    }

    const fresh = createSecret();
    const issued = await client.query(
      `INSERT INTO agent_credentials (server_id, credential_hash, expires_at) VALUES ($1, $2, now() + make_interval(days => $3)) RETURNING expires_at AS "expiresAt"`,
      [serverId, hashSecret(fresh), CREDENTIAL_LIFETIME_DAYS],
    );
    await client.query(
      `UPDATE agent_credentials SET expires_at = LEAST(COALESCE(expires_at, 'infinity'::timestamptz), now() + make_interval(hours => $2)) WHERE id = $1`,
      [id, OLD_CREDENTIAL_GRACE_HOURS],
    );
    await client.query("COMMIT");
    return NextResponse.json({ credential: fresh, expiresAt: issued.rows[0].expiresAt });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
