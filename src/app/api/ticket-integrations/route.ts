import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { encryptSecret } from "@/lib/secrets";
import { publicIntegration, validateIntegrationUrls, validateTicketInput } from "@/lib/ticket-integrations";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const result = await db.query(
    `SELECT ti.id, ti.kind, ti.name, ti.enabled, ti.min_severity, ti.config,
            (SELECT count(*)::int FROM incident_external_tickets t WHERE t.integration_id = ti.id AND t.status IN ('open', 'closed')) AS "ticketCount",
            (SELECT count(*)::int FROM incident_external_tickets t WHERE t.integration_id = ti.id AND t.status IN ('pending', 'failed') AND t.last_error IS NOT NULL) AS "errorCount",
            (SELECT t.last_error FROM incident_external_tickets t WHERE t.integration_id = ti.id AND t.last_error IS NOT NULL AND t.status IN ('pending', 'failed', 'open') ORDER BY t.created_at DESC LIMIT 1) AS "lastError"
     FROM ticket_integrations ti ORDER BY ti.created_at`);
  const integrations = result.rows.map((row) => ({ ...publicIntegration(row), ticketCount: row.ticketCount, errorCount: row.errorCount, lastError: row.lastError }));
  return NextResponse.json({ integrations });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  const parsed = validateTicketInput(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const v = parsed.value;
  const urlError = await validateIntegrationUrls(v.kind, v.config);
  if (urlError) return NextResponse.json({ error: urlError }, { status: 400 });
  try {
    const created = await db.query(
      `INSERT INTO ticket_integrations (kind, name, enabled, min_severity, config, credentials_ciphertext, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [v.kind, v.name, v.enabled, v.minSeverity, JSON.stringify(v.config), encryptSecret(JSON.stringify(v.credentials)), authz.admin.id]);
    const id = created.rows[0].id as string;
    await logAudit({ actorId: authz.admin.id, action: "ticket_integration.create", targetType: "ticket_integration", targetId: id, detail: { kind: v.kind, name: v.name, minSeverity: v.minSeverity, enabled: v.enabled } });
    return NextResponse.json({ id }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return NextResponse.json({ error: "An integration with this name already exists." }, { status: 409 });
    throw error;
  }
}
