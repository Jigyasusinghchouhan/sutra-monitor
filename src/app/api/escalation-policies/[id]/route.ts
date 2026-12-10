import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { isUuid, validateChannelName, validateSteps } from "@/lib/notification-channels";

export const runtime = "nodejs";

/** Replaces name / enabled / steps. The scope (default vs one server) is fixed at creation. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Policy not found." }, { status: 404 });
  const body = await request.json().catch(() => null);
  if (body?.name !== undefined) { const e = validateChannelName(body.name); if (e) return NextResponse.json({ error: e.replace("Name", "Policy name") }, { status: 400 }); }
  const steps = body?.steps === undefined ? null : validateSteps(body.steps);
  if (steps && !steps.ok) return NextResponse.json({ error: steps.error }, { status: 400 });
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const updated = await client.query(
      "UPDATE escalation_policies SET name = COALESCE($2, name), enabled = COALESCE($3, enabled), updated_at = now() WHERE id = $1 RETURNING id",
      [id, body?.name !== undefined ? String(body.name).trim() : null, typeof body?.enabled === "boolean" ? body.enabled : null]);
    if (updated.rowCount === 0) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Policy not found." }, { status: 404 }); }
    if (steps && steps.ok) {
      await client.query("DELETE FROM escalation_steps WHERE policy_id = $1", [id]);
      for (const [i, step] of steps.steps.entries()) {
        await client.query("INSERT INTO escalation_steps (policy_id, step_order, delay_minutes, channel_id, oncall_schedule_id) VALUES ($1, $2, $3, $4, $5)", [id, i + 1, step.delayMinutes, step.channelId, step.scheduleId]);
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if ((error as { code?: string }).code === "23503") return NextResponse.json({ error: "A channel or schedule in this policy no longer exists." }, { status: 400 });
    throw error;
  } finally { client.release(); }
  await logAudit({ actorId: admin.id, action: "escalation_policy.update", targetType: "escalation_policy", targetId: id, detail: { name: body?.name, enabled: body?.enabled, steps: steps && steps.ok ? steps.steps.length : undefined } });
  return NextResponse.json({ updated: true });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Policy not found." }, { status: 404 });
  const result = await db.query("DELETE FROM escalation_policies WHERE id = $1 RETURNING name", [id]);
  if (result.rowCount === 0) return NextResponse.json({ error: "Policy not found." }, { status: 404 });
  await logAudit({ actorId: admin.id, action: "escalation_policy.delete", targetType: "escalation_policy", targetId: id, detail: { name: result.rows[0].name } });
  return NextResponse.json({ deleted: true });
}
