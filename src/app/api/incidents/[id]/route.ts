import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { recordStatusEvent } from "@/lib/status-events";

export const runtime = "nodejs";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const { id } = await params;
  const result = await db.query(
    `SELECT i.id, i.check_id AS "checkId", i.status, i.severity, i.summary,
            i.opened_at AS "openedAt", i.acknowledged_at AS "acknowledgedAt", i.resolved_at AS "resolvedAt", i.escalated_at AS "escalatedAt", i.auto_resolved AS "autoResolved", i.root_cause AS "rootCause",
            c.name AS "checkName", c.check_type AS "checkType", c.config - ARRAY['authPasswordCiphertext', 'authPassword', 'headers', 'body', 'authUsername'] AS config,
            s.id AS "serverId", s.display_name AS "serverName", s.hostname,
            ra.email AS "resolvedByEmail",
            COALESCE((SELECT json_agg(json_build_object('id', t.id, 'kind', ti.kind, 'integration', ti.name, 'key', t.external_key, 'url', t.url, 'status', t.status, 'error', t.last_error) ORDER BY t.created_at)
                      FROM incident_external_tickets t JOIN ticket_integrations ti ON ti.id = t.integration_id WHERE t.incident_id = i.id), '[]'::json) AS "externalTickets"
     FROM incidents i
     JOIN checks c ON c.id = i.check_id
     LEFT JOIN servers s ON s.id = c.server_id
     LEFT JOIN admins ra ON ra.id = i.resolved_by
     WHERE i.id = $1`,
    [id],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Incident not found." }, { status: 404 });
  return NextResponse.json({ incident: result.rows[0] });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("incidents:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const action = body?.action;
  if (action !== "acknowledge" && action !== "resolve") return NextResponse.json({ error: "Action must be acknowledge or resolve." }, { status: 400 });
  const client = await db.connect();
  let result;
  try {
    await client.query("BEGIN");
    result = action === "acknowledge"
      ? await client.query("UPDATE incidents SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = $2 WHERE id = $1 AND status = 'open' RETURNING id, status", [id, admin.id])
      : await client.query("UPDATE incidents SET status = 'resolved', resolved_at = now(), resolved_by = $2, auto_resolved = false WHERE id = $1 AND status IN ('open', 'acknowledged') RETURNING id, status", [id, admin.id]);
    if (action === "resolve" && result.rowCount === 1) {
      // A manual resolve must tell the channels that were told about the failure. Deterministic keys: at most
      // one recovery notice per channel per incident (the worker also uses these keys when a check recovers).
      await client.query(
        `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, status, sent_at) VALUES ($1, 'dashboard', 'recovery', $2, 'sent', now()) ON CONFLICT DO NOTHING`,
        [id, `dashboard:recovery:${id}`],
      );
      await client.query(
        `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key)
         SELECT $1::uuid, f.channel, 'recovery', f.channel || ':recovery:' || $1::uuid::text
         FROM notifications f WHERE f.incident_id = $1::uuid AND f.event_type = 'failure' AND f.status = 'sent' AND f.channel IN ('teams', 'smtp', 'power_automate')
         ON CONFLICT DO NOTHING`,
        [id],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  if (result.rowCount !== 1) return NextResponse.json({ error: "Incident not found or already closed." }, { status: 404 });
  if (action === "resolve") {
    const info = await db.query(`SELECT c.server_id AS "serverId", c.name FROM incidents i JOIN checks c ON c.id = i.check_id WHERE i.id = $1`, [id]);
    await recordStatusEvent({ type: "incident.resolved", serverId: info.rows[0]?.serverId ?? null, subject: info.rows[0]?.name ?? null, detail: "Resolved manually" });
  }
  await logAudit({ actorId: admin.id, action: `incident.${action}`, targetType: "incident", targetId: id });
  return NextResponse.json({ incident: result.rows[0] });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("incidents:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;

  const incident = await db.query(
    `SELECT i.id, i.status, i.severity, i.opened_at, i.resolved_at, c.name AS "checkName", s.display_name AS "serverName"
     FROM incidents i JOIN checks c ON c.id = i.check_id LEFT JOIN servers s ON s.id = c.server_id
     WHERE i.id = $1`,
    [id],
  );
  if (incident.rowCount !== 1) return NextResponse.json({ error: "Incident not found." }, { status: 404 });
  const row = incident.rows[0];

  const tx = await db.connect();
  try {
    await tx.query("BEGIN");
    await tx.query(
      `INSERT INTO incident_deletion_log (incident_id, check_name, server_name, severity, status_at_deletion, opened_at, resolved_at, deleted_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [row.id, row.checkName, row.serverName, row.severity, row.status, row.opened_at, row.resolved_at, admin.id],
    );
    await tx.query("DELETE FROM notifications WHERE incident_id = $1", [id]);
    await tx.query("DELETE FROM incident_reports WHERE incident_id = $1", [id]);
    await tx.query("DELETE FROM incidents WHERE id = $1", [id]);
    await tx.query("COMMIT");
  } catch (error) {
    await tx.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    tx.release();
  }
  await logAudit({ actorId: admin.id, action: "incident.delete", targetType: "incident", targetId: id, detail: { checkName: row.checkName } });

  return NextResponse.json({ deleted: true });
}
