import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { resolveAgentServerId } from "@/lib/agent-auth";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const serverId = await resolveAgentServerId(request);
  if (!serverId) return NextResponse.json({ error: "A valid bearer credential is required." }, { status: 401 });

  const result = await db.query(
    `SELECT c.id, c.check_type AS "checkType", c.name, (c.config - 'authPasswordCiphertext') AS config, c.interval_sec AS "intervalSec"
     FROM checks c
     WHERE c.server_id = $1 AND c.enabled = true AND c.paused_at IS NULL AND c.archived_at IS NULL
     ORDER BY c.created_at ASC`,
    [serverId],
  );
  return NextResponse.json({ checks: result.rows });
}
