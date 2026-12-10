import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "Send now": queues one immediate delivery; the worker sends it within ~30 s and records the outcome in last_status / last_error. */
export async function POST(_request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return fail("Schedule not found.", 404);
  const result = await db.query(`UPDATE report_schedules SET send_now_requested_at = now() WHERE id = $1 RETURNING name`, [id]);
  if (!result.rowCount) return fail("Schedule not found.", 404);
  await logAudit({ actorId: authz.admin.id, action: "report_schedule.send_now", targetType: "report_schedule", targetId: id, detail: { name: result.rows[0].name } });
  return ok({ id, queued: true }, { status: 202 });
}
