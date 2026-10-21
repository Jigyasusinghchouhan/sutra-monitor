import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read");
  if ("error" in authz) return authz.error;

  const result = await db.query(`
    SELECT r.id, r.incident_id AS "incidentId", r.incident_name AS "incidentName",
           r.issue_impact AS "issueImpact", r.what_happened AS "whatHappened",
           r.resolved_by AS "resolvedBy", r.rca, r.resolution_action AS "resolutionAction",
           r.incident_date AS "incidentDate", r.created_at AS "createdAt", r.updated_at AS "updatedAt",
           i.status AS "incidentStatus", i.severity, i.opened_at AS "openedAt",
           i.resolved_at AS "resolvedAt", i.auto_resolved AS "autoResolved",
           c.name AS "checkName", c.check_type AS "checkType",
           s.display_name AS "serverName"
    FROM incident_reports r
    JOIN incidents i ON i.id = r.incident_id
    JOIN checks c ON c.id = i.check_id
    LEFT JOIN servers s ON s.id = c.server_id
    ORDER BY r.updated_at DESC, r.created_at DESC
    LIMIT 200
  `);

  return NextResponse.json({ reports: result.rows });
}
