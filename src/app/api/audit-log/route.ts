import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const authz = await authorize("audit:read"); if ("error" in authz) return authz.error;

  const action = request.nextUrl.searchParams.get("action");
  const targetType = request.nextUrl.searchParams.get("targetType");

  const conditions: string[] = [];
  const values: unknown[] = [];
  if (action) { values.push(action); conditions.push(`a.action = $${values.length}`); }
  if (targetType) { values.push(targetType); conditions.push(`a.target_type = $${values.length}`); }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const result = await db.query(
    `SELECT a.id, a.action, a.target_type AS "targetType", a.target_id AS "targetId", a.detail, a.created_at AS "createdAt",
            ad.email AS "actorEmail"
     FROM audit_log a
     LEFT JOIN admins ad ON ad.id = a.actor_id
     ${where}
     ORDER BY a.created_at DESC
     LIMIT 500`,
    values,
  );
  return NextResponse.json({ entries: result.rows });
}
