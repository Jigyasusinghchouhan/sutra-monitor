import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

const REQUIRED_FIELDS = ["incidentName", "issueImpact", "whatHappened", "resolvedBy", "rca", "resolutionAction", "incidentDate"] as const;

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const { id } = await params;
  const result = await db.query(
    `SELECT incident_name AS "incidentName", issue_impact AS "issueImpact", what_happened AS "whatHappened",
            resolved_by AS "resolvedBy", rca, resolution_action AS "resolutionAction",
            incident_date AS "incidentDate", created_at AS "createdAt", updated_at AS "updatedAt"
     FROM incident_reports WHERE incident_id = $1`,
    [id],
  );
  return NextResponse.json({ report: result.rows[0] ?? null });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("incidents:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;

  const incidentCheck = await db.query("SELECT id FROM incidents WHERE id = $1", [id]);
  if (incidentCheck.rowCount !== 1) return NextResponse.json({ error: "Incident not found." }, { status: 404 });

  const body = await request.json().catch(() => null);
  for (const field of REQUIRED_FIELDS) {
    if (typeof body?.[field] !== "string" || !body[field].trim()) {
      return NextResponse.json({ error: "All fields are required." }, { status: 400 });
    }
  }
  if (Number.isNaN(Date.parse(body.incidentDate))) return NextResponse.json({ error: "Invalid date." }, { status: 400 });

  const result = await db.query(
    `INSERT INTO incident_reports (incident_id, incident_name, issue_impact, what_happened, resolved_by, rca, resolution_action, incident_date, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (incident_id) DO UPDATE SET
       incident_name = EXCLUDED.incident_name, issue_impact = EXCLUDED.issue_impact, what_happened = EXCLUDED.what_happened,
       resolved_by = EXCLUDED.resolved_by, rca = EXCLUDED.rca, resolution_action = EXCLUDED.resolution_action,
       incident_date = EXCLUDED.incident_date, updated_at = now()
     RETURNING incident_name AS "incidentName", issue_impact AS "issueImpact", what_happened AS "whatHappened",
       resolved_by AS "resolvedBy", rca, resolution_action AS "resolutionAction",
       incident_date AS "incidentDate", created_at AS "createdAt", updated_at AS "updatedAt"`,
    [id, body.incidentName.trim(), body.issueImpact.trim(), body.whatHappened.trim(), body.resolvedBy.trim(), body.rca.trim(), body.resolutionAction.trim(), body.incidentDate, admin.id],
  );

  await logAudit({ actorId: admin.id, action: "incident.report", targetType: "incident", targetId: id });
  return NextResponse.json({ report: result.rows[0] });
}
