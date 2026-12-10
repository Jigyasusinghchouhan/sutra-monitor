import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { isUuid, validateChannelName, validateSteps } from "@/lib/notification-channels";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const result = await db.query(
    `SELECT p.id, p.name, p.enabled, p.server_id AS "serverId", s.display_name AS "serverName",
            COALESCE((SELECT json_agg(json_build_object('order', st.step_order, 'delayMinutes', st.delay_minutes, 'channelId', st.channel_id, 'channelName', COALESCE(ch.name, 'On call: ' || sc.name), 'kind', ch.kind, 'scheduleId', st.oncall_schedule_id) ORDER BY st.step_order)
                      FROM escalation_steps st LEFT JOIN notification_channels ch ON ch.id = st.channel_id LEFT JOIN on_call_schedules sc ON sc.id = st.oncall_schedule_id WHERE st.policy_id = p.id), '[]'::json) AS steps
     FROM escalation_policies p LEFT JOIN servers s ON s.id = p.server_id ORDER BY (p.server_id IS NOT NULL), p.created_at`);
  return NextResponse.json({ policies: result.rows });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const body = await request.json().catch(() => null);
  const nameError = validateChannelName(body?.name);
  if (nameError) return NextResponse.json({ error: nameError.replace("Name", "Policy name") }, { status: 400 });
  const steps = validateSteps(body?.steps);
  if (!steps.ok) return NextResponse.json({ error: steps.error }, { status: 400 });
  const serverId = body?.serverId == null || body.serverId === "" ? null : body.serverId;
  if (serverId !== null && !isUuid(serverId)) return NextResponse.json({ error: "serverId must be a server id." }, { status: 400 });
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const policy = await client.query("INSERT INTO escalation_policies (name, enabled, server_id, created_by) VALUES ($1, $2, $3, $4) RETURNING id", [String(body.name).trim(), body?.enabled !== false, serverId, admin.id]);
    const id = policy.rows[0].id as string;
    for (const [i, step] of steps.steps.entries()) {
      await client.query("INSERT INTO escalation_steps (policy_id, step_order, delay_minutes, channel_id, oncall_schedule_id) VALUES ($1, $2, $3, $4, $5)", [id, i + 1, step.delayMinutes, step.channelId, step.scheduleId]);
    }
    await client.query("COMMIT");
    await logAudit({ actorId: admin.id, action: "escalation_policy.create", targetType: "escalation_policy", targetId: id, detail: { name: body.name, serverId, steps: steps.steps.length } });
    return NextResponse.json({ id }, { status: 201 });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const code = (error as { code?: string }).code;
    if (code === "23505") return NextResponse.json({ error: serverId ? "That server already has an escalation policy." : "A default escalation policy already exists." }, { status: 409 });
    if (code === "23503") return NextResponse.json({ error: "A channel, schedule or server in this policy no longer exists." }, { status: 400 });
    throw error;
  } finally { client.release(); }
}
