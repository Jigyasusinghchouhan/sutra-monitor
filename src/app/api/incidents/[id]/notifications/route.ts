import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const { id } = await params;
  const result = await db.query(
    `SELECT id, channel, event_type AS "eventType", status, attempts,
            sent_at AS "sentAt", last_attempt_at AS "lastAttemptAt", error_detail AS "errorDetail", skip_reason AS "skipReason", next_attempt_at AS "nextAttemptAt"
     FROM notifications WHERE incident_id = $1 ORDER BY created_at ASC`,
    [id],
  );
  return NextResponse.json({ notifications: result.rows });
}
