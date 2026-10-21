import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { SNOOZE_MINUTES, isSnoozeMinutes, type SnoozeResponse } from "@/lib/features/f04-types";

export const runtime = "nodejs";

/** F04: snooze a check for 15/60/240/1440 minutes. While snoozed the worker keeps recording results but opens no new
 * incident and sends no failure/reminder/escalation notification; recoveries still resolve and notify. Re-snoozing
 * replaces the previous expiry. The snooze simply expires (compared with now()), no cleanup job. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("checks:write"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Check not found.", 404);
  const body = await request.json().catch(() => null) as { minutes?: unknown } | null;
  const minutes = body?.minutes;
  if (!isSnoozeMinutes(minutes)) return fail(`minutes must be one of ${SNOOZE_MINUTES.join(", ")}.`);

  const result = await db.query(
    `UPDATE checks SET snoozed_until = now() + ($2 * interval '1 minute'), snoozed_by = $3
     WHERE id = $1 AND archived_at IS NULL
     RETURNING id, name, snoozed_until`,
    [id, minutes, authz.admin.id],
  );
  if (result.rowCount !== 1) return fail("Check not found.", 404);
  const row = result.rows[0] as { id: string; name: string; snoozed_until: Date };
  const snoozedUntil = new Date(row.snoozed_until).toISOString();
  await logAudit({ actorId: authz.admin.id, action: "check.snooze", targetType: "check", targetId: id, detail: { name: row.name, minutes, snoozedUntil } });
  return ok<SnoozeResponse>({ checkId: id, snoozedUntil, snoozedBy: authz.admin.id });
}

/** F04: end a snooze now. Idempotent: unsnoozing a check that is not snoozed still succeeds (and is audited). */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("checks:write"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Check not found.", 404);

  const result = await db.query(
    `UPDATE checks SET snoozed_until = NULL, snoozed_by = NULL WHERE id = $1 AND archived_at IS NULL RETURNING id, name`,
    [id],
  );
  if (result.rowCount !== 1) return fail("Check not found.", 404);
  await logAudit({ actorId: authz.admin.id, action: "check.unsnooze", targetType: "check", targetId: id, detail: { name: result.rows[0].name } });
  return ok<SnoozeResponse>({ checkId: id, snoozedUntil: null, snoozedBy: null });
}
