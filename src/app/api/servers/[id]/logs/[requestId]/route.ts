import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string; requestId: string }> }) {
  const authz = await authorize("logs:read"); if ("error" in authz) return authz.error;
  const { id, requestId } = await params;
  const result = await db.query(
    `SELECT id, status, log_text AS "logText", error_detail AS "errorDetail", requested_at AS "requestedAt", completed_at AS "completedAt"
     FROM log_requests WHERE id = $1 AND server_id = $2`,
    [requestId, id],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Log request not found." }, { status: 404 });
  return NextResponse.json({ request: result.rows[0] });
}
