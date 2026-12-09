import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const { id } = await params;
  const result = await db.query(
    `SELECT s.check_id AS "checkId", c.name AS "checkName", s.consecutive_failures AS "consecutiveFailures",
            s.first_suppressed_at AS "firstSuppressedAt", s.last_suppressed_at AS "lastSuppressedAt"
     FROM maintenance_suppressions s
     JOIN checks c ON c.id = s.check_id
     WHERE s.maintenance_window_id = $1
     ORDER BY s.last_suppressed_at DESC`,
    [id],
  );
  return NextResponse.json({ suppressions: result.rows });
}
