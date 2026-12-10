import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { validateRuleInput } from "@/lib/alert-rules";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invalid rule id." }, { status: 400 });
  const parsed = validateRuleInput(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const r = parsed.value;
  try {
    const updated = await db.query(
      `UPDATE alert_rules SET name = $2, enabled = $3, metric = $4, scope_kind = $5, scope_tag = $6, scope_server_id = $7, condition = $8, duration_minutes = $9, severity = $10, updated_at = now()
       WHERE id = $1 RETURNING id`,
      [id, r.name, r.enabled, r.metric, r.scope.kind, r.scope.kind === "tag" ? r.scope.tag : null, r.scope.kind === "server" ? r.scope.serverId : null, JSON.stringify(r.condition), r.durationMinutes, r.severity]);
    if (updated.rowCount === 0) return NextResponse.json({ error: "Rule not found." }, { status: 404 });
    await logAudit({ actorId: authz.admin.id, action: "alert_rule.update", targetType: "alert_rule", targetId: id, detail: { name: r.name, enabled: r.enabled, metric: r.metric, scope: r.scope, condition: r.condition, durationMinutes: r.durationMinutes, severity: r.severity } });
    return NextResponse.json({ id });
  } catch (error) {
    if ((error as { code?: string }).code === "23503") return NextResponse.json({ error: "That server no longer exists." }, { status: 400 });
    throw error;
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invalid rule id." }, { status: 400 });
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const rule = await client.query("DELETE FROM alert_rules WHERE id = $1 RETURNING name", [id]);
    if (rule.rowCount === 0) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Rule not found." }, { status: 404 }); }
    // Its synthetic checks are archived (history and incidents stay); the worker resolves their open incidents on its next cycle.
    const archived = await client.query("UPDATE checks SET archived_at = now() WHERE check_type = 'metric_rule' AND archived_at IS NULL AND config->>'ruleId' = $1", [id]);
    await client.query("COMMIT");
    await logAudit({ actorId: authz.admin.id, action: "alert_rule.delete", targetType: "alert_rule", targetId: id, detail: { name: rule.rows[0].name, checksArchived: archived.rowCount ?? 0 } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
}
