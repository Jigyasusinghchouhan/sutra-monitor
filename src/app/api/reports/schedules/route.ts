import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { isCadence, nextRunAfter, parseRecipients } from "../../../../../apps/worker/src/sla-schedule";

export const runtime = "nodejs";

const COLUMNS = `id, name, cadence, recipients, enabled, next_run_at AS "nextRunAt", last_run_at AS "lastRunAt", last_status AS "lastStatus", last_error AS "lastError", (send_now_requested_at IS NOT NULL) AS "sendPending"`;

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const result = await db.query(`SELECT ${COLUMNS} FROM report_schedules ORDER BY created_at DESC`);
  return ok({ schedules: result.rows });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const body = (await request.json().catch(() => null)) as { name?: unknown; cadence?: unknown; recipients?: unknown } | null;
  if (!body) return fail("Invalid request body.");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 120) return fail("Name must be 1-120 characters.");
  if (!isCadence(body.cadence)) return fail("Cadence must be weekly or monthly.");
  const parsed = parseRecipients(body.recipients);
  if ("error" in parsed) return fail(parsed.error);
  const result = await db.query(
    `INSERT INTO report_schedules (name, cadence, recipients, next_run_at, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
    [name, body.cadence, parsed.recipients, nextRunAfter(body.cadence, new Date()), authz.admin.id]);
  await logAudit({ actorId: authz.admin.id, action: "report_schedule.create", targetType: "report_schedule", targetId: result.rows[0].id, detail: { cadence: body.cadence, recipients: parsed.recipients.length } });
  return ok({ schedule: result.rows[0] }, { status: 201 });
}
