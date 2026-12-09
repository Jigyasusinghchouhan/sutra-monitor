import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { UUID_RE } from "@/lib/server-config";
import { DEFAULT_SCHEDULE, describeSchedule, isWithinWorkingHours, localParts, validateSchedule, type NotificationSchedule } from "../../../../../../apps/worker/src/notification-schedule";

export const runtime = "nodejs";

const SELECT = `SELECT enabled, timezone, days, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end" FROM server_notification_schedules WHERE server_id = $1`;
type Row = { enabled: boolean; timezone: string; days: number[]; start: string; end: string };
const toSchedule = (r: Row): NotificationSchedule => ({ enabled: r.enabled, timezone: r.timezone, days: r.days.map(Number), start: r.start, end: r.end });

/** The schedule plus what it means right now, so the UI never has to recompute it. A server with no schedule reports the defaults, disabled. */
function view(schedule: NotificationSchedule, configured: boolean) {
  const now = new Date();
  const paused = schedule.enabled && !isWithinWorkingHours(schedule, now);
  const { weekday, minutes } = localParts(now, schedule.timezone);
  return { configured, schedule, paused, description: describeSchedule(schedule), localNow: { weekday, time: `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}` } };
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const server = await db.query("SELECT 1 FROM servers WHERE id = $1 AND revoked_at IS NULL", [id]);
  if (server.rowCount !== 1) return fail("Server not found.", 404);
  const r = await db.query(SELECT, [id]);
  return ok(view(r.rows[0] ? toSchedule(r.rows[0] as Row) : DEFAULT_SCHEDULE, r.rowCount === 1));
}

/** Create or change a server's schedule. Administrators only; every change is audited with before and after. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("servers:write"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const body = await request.json().catch(() => null);
  const parsed = validateSchedule(body);
  if (!parsed.ok) return fail(parsed.errors.join(" "));
  const next = parsed.value;

  const server = await db.query("SELECT 1 FROM servers WHERE id = $1 AND revoked_at IS NULL", [id]);
  if (server.rowCount !== 1) return fail("Server not found.", 404);
  const before = await db.query(SELECT, [id]);
  const prev = before.rows[0] ? toSchedule(before.rows[0] as Row) : null;

  await db.query(
    `INSERT INTO server_notification_schedules (server_id, enabled, timezone, days, start_time, end_time, created_by, updated_by)
     VALUES ($1, $2, $3, $4::smallint[], $5::time, $6::time, $7, $7)
     ON CONFLICT (server_id) DO UPDATE SET enabled = EXCLUDED.enabled, timezone = EXCLUDED.timezone, days = EXCLUDED.days,
       start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [id, next.enabled, next.timezone, next.days, next.start, next.end, authz.admin.id],
  );
  const action = !prev ? "notification_schedule.create" : prev.enabled !== next.enabled ? (next.enabled ? "notification_schedule.enable" : "notification_schedule.disable") : "notification_schedule.update";
  await logAudit({ actorId: authz.admin.id, action, targetType: "server", targetId: id, detail: { before: prev, after: next } });
  return ok(view(next, true));
}
