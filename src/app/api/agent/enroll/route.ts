import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { createSecret, hashSecret } from "@/lib/agent-crypto";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const token = typeof body?.token === "string" ? body.token : "";
  const agentVersion = typeof body?.agentVersion === "string" ? body.agentVersion.slice(0, 80) : null;

  if (!token) return NextResponse.json({ error: "Enrollment token is required." }, { status: 400 });

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const tokenResult = await client.query(
      `SELECT id, used_by_server AS server_id
       FROM enrollment_tokens
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
       FOR UPDATE`,
      [hashSecret(token)],
    );
    if (tokenResult.rowCount !== 1) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Enrollment token is invalid or expired." }, { status: 400 });
    }

    const { id: tokenId, server_id: serverId } = tokenResult.rows[0];
    const credential = createSecret();
    // Re-enrolling (lost or replaced agent) supersedes every earlier credential, so a server never accumulates
    // several valid credentials and a leaked old one stops working the moment the new agent enrolls.
    await client.query("UPDATE agent_credentials SET revoked_at = now() WHERE server_id = $1 AND revoked_at IS NULL", [serverId]);
    await client.query(
      `INSERT INTO agent_credentials (server_id, credential_hash, expires_at)
       VALUES ($1, $2, now() + make_interval(days => $3))`,
      [serverId, hashSecret(credential), Number(process.env.MONITOR_AGENT_CREDENTIAL_DAYS ?? 180)],
    );
    await client.query("UPDATE enrollment_tokens SET used_at = now() WHERE id = $1", [tokenId]);
    const live = await client.query("UPDATE servers SET status = 'active', enrolled_at = now(), agent_version = $1 WHERE id = $2 AND revoked_at IS NULL RETURNING id", [agentVersion, serverId]);
    if (live.rowCount !== 1) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Enrollment token is invalid or expired." }, { status: 400 }); }
    await client.query("COMMIT");

    return NextResponse.json({ serverId, credential, protocolVersion: 1 }, { status: 201 });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
