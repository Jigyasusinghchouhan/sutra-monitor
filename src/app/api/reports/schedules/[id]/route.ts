import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { nextRunAfter, type Cadence } from "../../../../../../apps/worker/src/sla-schedule";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** PATCH { enabled: boolean } pauses / resumes a schedule. Resuming recomputes the next run so a long pause never fires a stale backlog. */
export async function PATCH(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return fail("Schedule not found.", 404);
  const body = (await request.json().catch(() => null)) as { enabled?: unknown } | null;
  if (typeof body?.enabled !== "boolean") return fail("enabled must be true or false.");
  const current = await db.query(`SELECT cadence FROM report_schedules WHERE id = $1`, [id]);
  if (!current.rowCount) return fail("Schedule not found.", 404);
  await db.query(`UPDATE report_schedules SET enabled = $2, next_run_at = CASE WHEN $2 THEN $3::timestamptz ELSE next_run_at END WHERE id = $1`, [id, body.enabled, nextRunAfter(current.rows[0].cadence as Cadence, new Date())]);
  await logAudit({ actorId: authz.admin.id, action: body.enabled ? "report_schedule.resume" : "report_schedule.pause", targetType: "report_schedule", targetId: id });
  return ok({ id, enabled: body.enabled });
}

export async function DELETE(_request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return fail("Schedule not found.", 404);
  const result = await db.query(`DELETE FROM report_schedules WHERE id = $1 RETURNING name`, [id]);
  if (!result.rowCount) return fail("Schedule not found.", 404);
  await logAudit({ actorId: authz.admin.id, action: "report_schedule.delete", targetType: "report_schedule", targetId: id, detail: { name: result.rows[0].name } });
  return ok({ id });
}
