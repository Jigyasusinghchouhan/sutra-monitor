import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { resolveAgentServerId } from "@/lib/agent-auth";

export const runtime = "nodejs";

const STALE_CLAIM_MINUTES = 2;

const resolveServerId = resolveAgentServerId;

export async function GET(request: NextRequest) {
  const serverId = await resolveServerId(request);
  if (!serverId) return NextResponse.json({ error: "Bearer credential is required." }, { status: 401 });

  await db.query(
    `UPDATE log_requests SET status = 'pending', claimed_at = NULL
     WHERE server_id = $1 AND status = 'in_progress' AND claimed_at < now() - ($2 || ' minutes')::interval`,
    [serverId, STALE_CLAIM_MINUTES],
  );

  const result = await db.query(
    `UPDATE log_requests SET status = 'in_progress', claimed_at = now()
     WHERE id IN (
       SELECT id FROM log_requests WHERE server_id = $1 AND status = 'pending' ORDER BY requested_at ASC FOR UPDATE SKIP LOCKED
     )
     RETURNING id, target_type AS "targetType", target, lines`,
    [serverId],
  );
  return NextResponse.json({ requests: result.rows });
}

export async function PATCH(request: NextRequest) {
  const serverId = await resolveServerId(request);
  if (!serverId) return NextResponse.json({ error: "Bearer credential is required." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const id = typeof body?.id === "string" ? body.id : "";
  const status = body?.status === "done" || body?.status === "failed" ? body.status : "";
  const logText = typeof body?.logText === "string" ? body.logText.slice(0, 200_000) : null;

  if (!id || !status) return NextResponse.json({ error: "id and status (done|failed) are required." }, { status: 400 });

  const result = await db.query(
    `UPDATE log_requests SET status = $3, completed_at = now(), ${status === "done" ? "log_text" : "error_detail"} = $4
     WHERE id = $1 AND server_id = $2 AND status = 'in_progress'
     RETURNING id`,
    [id, serverId, status, logText],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Log request not found or already completed." }, { status: 404 });
  return NextResponse.json({ updated: true });
}
