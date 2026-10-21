import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { resolveAgentServerId } from "@/lib/agent-auth";

export const runtime = "nodejs";

const resolveServerId = resolveAgentServerId;

// If a claimed command's report-back never arrives (agent crash, network blip, a deploy racing the
// poll — all observed), it would otherwise sit 'in_progress' forever and never get retried OR
// (the worse failure mode, seen in production) sit 'pending' forever and get re-executed on every
// single heartbeat. Reclaiming anything claimed more than this long ago bounds both failure modes.
const STALE_CLAIM_MINUTES = 2;

export async function GET(request: NextRequest) {
  const serverId = await resolveServerId(request);
  if (!serverId) return NextResponse.json({ error: "Bearer credential is required." }, { status: 401 });

  await db.query(
    `UPDATE agent_commands SET status = 'pending', claimed_at = NULL
     WHERE server_id = $1 AND status = 'in_progress' AND claimed_at < now() - ($2 || ' minutes')::interval`,
    [serverId, STALE_CLAIM_MINUTES],
  );

  // Atomic claim: marks commands 'in_progress' as part of the same query that fetches them, so a
  // command is never fetched by two overlapping requests and never silently re-run just because a
  // later report-back failed — only a stale, truly abandoned claim (above) is eligible again.
  const result = await db.query(
    `UPDATE agent_commands SET status = 'in_progress', claimed_at = now()
     WHERE id IN (
       SELECT id FROM agent_commands WHERE server_id = $1 AND status = 'pending' ORDER BY requested_at ASC FOR UPDATE SKIP LOCKED
     )
     RETURNING id, command_type AS "commandType", target`,
    [serverId],
  );
  return NextResponse.json({ commands: result.rows });
}

export async function PATCH(request: NextRequest) {
  const serverId = await resolveServerId(request);
  if (!serverId) return NextResponse.json({ error: "Bearer credential is required." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const id = typeof body?.id === "string" ? body.id : "";
  const status = body?.status === "done" || body?.status === "failed" ? body.status : "";
  const resultDetail = typeof body?.resultDetail === "string" ? body.resultDetail.slice(0, 2000) : null;

  if (!id || !status) return NextResponse.json({ error: "id and status (done|failed) are required." }, { status: 400 });

  const result = await db.query(
    `UPDATE agent_commands SET status = $3, completed_at = now(), result_detail = $4
     WHERE id = $1 AND server_id = $2 AND status = 'in_progress'
     RETURNING id`,
    [id, serverId, status, resultDetail],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Command not found or already completed." }, { status: 404 });
  return NextResponse.json({ updated: true });
}
