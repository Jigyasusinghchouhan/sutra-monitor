import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { describeCondition, validateRuleInput } from "@/lib/alert-rules";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const result = await db.query(
    `SELECT r.id, r.name, r.enabled, r.metric, r.scope_kind AS "scopeKind", r.scope_tag AS "scopeTag", r.scope_server_id AS "scopeServerId", s.display_name AS "scopeServerName",
            r.condition, r.duration_minutes AS "durationMinutes", r.severity, r.created_at AS "createdAt", r.updated_at AS "updatedAt",
            (SELECT count(*)::int FROM checks c JOIN incidents i ON i.check_id = c.id AND i.status IN ('open', 'acknowledged')
              WHERE c.check_type = 'metric_rule' AND c.archived_at IS NULL AND c.config->>'ruleId' = r.id::text) AS "firingCount",
            (SELECT count(*)::int FROM checks c WHERE c.check_type = 'metric_rule' AND c.archived_at IS NULL AND c.config->>'ruleId' = r.id::text) AS "targetCount"
     FROM alert_rules r LEFT JOIN servers s ON s.id = r.scope_server_id ORDER BY r.created_at DESC`);
  const rules = result.rows.map((row) => ({ ...row, summary: describeCondition(row.metric, { condition: row.condition, durationMinutes: row.durationMinutes }) }));
  return NextResponse.json({ rules });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  const parsed = validateRuleInput(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const r = parsed.value;
  try {
    const created = await db.query(
      `INSERT INTO alert_rules (name, enabled, metric, scope_kind, scope_tag, scope_server_id, condition, duration_minutes, severity, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [r.name, r.enabled, r.metric, r.scope.kind, r.scope.kind === "tag" ? r.scope.tag : null, r.scope.kind === "server" ? r.scope.serverId : null, JSON.stringify(r.condition), r.durationMinutes, r.severity, authz.admin.id]);
    const id = created.rows[0].id as string;
    await logAudit({ actorId: authz.admin.id, action: "alert_rule.create", targetType: "alert_rule", targetId: id, detail: { name: r.name, metric: r.metric, scope: r.scope, condition: r.condition, durationMinutes: r.durationMinutes, severity: r.severity } });
    return NextResponse.json({ id }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code === "23503") return NextResponse.json({ error: "That server no longer exists." }, { status: 400 });
    throw error;
  }
}
