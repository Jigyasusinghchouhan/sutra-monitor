import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const result = await db.query(`
    SELECT l.id, l.check_name AS "checkName", l.server_name AS "serverName", l.severity,
           l.status_at_deletion AS "statusAtDeletion", l.opened_at AS "openedAt", l.resolved_at AS "resolvedAt",
           l.deleted_at AS "deletedAt", a.email AS "deletedByEmail"
    FROM incident_deletion_log l
    LEFT JOIN admins a ON a.id = l.deleted_by
    ORDER BY l.deleted_at DESC
    LIMIT 100
  `);
  return NextResponse.json({ deletions: result.rows });
}
