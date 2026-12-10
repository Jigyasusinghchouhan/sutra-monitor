import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { listSchedules, loadOverrides } from "@/lib/on-call-store";
import { onCallTimeline, resolveNextOnCall, resolveOnCall, validateScheduleInput } from "../../../../apps/worker/src/on-call-rotation";

export const runtime = "nodejs";
const DAY = 86_400_000;

/** Every schedule with who is on call now / next, its overrides and a 4-week timeline. Readable by anyone who can see monitoring data. */
export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const now = new Date();
  const to = new Date(now.getTime() + 28 * DAY);
  const [schedules, overrides, people] = await Promise.all([
    listSchedules(), loadOverrides(null, new Date(now.getTime() - DAY), to),
    db.query("SELECT id, email FROM admins WHERE is_active = true"),
  ]);
  const emailOf = new Map(people.rows.map((p) => [String(p.id), String(p.email)]));
  const name = (id: string) => emailOf.get(id) ?? "Unknown user";
  return NextResponse.json({
    now: now.toISOString(),
    schedules: schedules.map((s) => {
      const own = overrides.filter((o) => o.scheduleId === s.id);
      const current = resolveOnCall(s, own, now);
      const next = resolveNextOnCall(s, own, now);
      return {
        id: s.id, name: s.name, timezone: s.timezone, rotation: s.rotation, handoffTime: s.handoffTime, handoffWeekday: s.handoffWeekday, anchorDate: s.anchorDate,
        hasIcalToken: s.hasIcalToken,
        participants: s.participants.map((id) => ({ id, email: name(id) })),
        onCallNow: current ? { userId: current.userId, email: name(current.userId), source: current.source, until: current.until.toISOString() } : null,
        onCallNext: next ? { userId: next.userId, email: name(next.userId), source: next.source, start: next.start.toISOString(), end: next.end.toISOString() } : null,
        overrides: own.filter((o) => o.endsAt.getTime() > now.getTime()).map((o) => ({ id: o.id, userId: o.userId, email: name(o.userId), startsAt: o.startsAt.toISOString(), endsAt: o.endsAt.toISOString(), reason: o.reason })),
        timeline: onCallTimeline(s, own, now, to).map((seg) => ({ start: seg.start.toISOString(), end: seg.end.toISOString(), userId: seg.userId, email: name(seg.userId), source: seg.source })),
      };
    }),
  });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const parsed = validateScheduleInput(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const v = parsed.value;
  const token = createSecret();
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(
      `INSERT INTO on_call_schedules (name, timezone, rotation, handoff_time, handoff_weekday, anchor_date, ical_token_hash, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [v.name, v.timezone, v.rotation, v.handoffTime, v.handoffWeekday, v.anchorDate, hashSecret(token), admin.id]);
    const id = r.rows[0].id as string;
    for (const [i, adminId] of v.participants.entries()) await client.query("INSERT INTO on_call_participants (schedule_id, position, admin_id) VALUES ($1, $2, $3)", [id, i + 1, adminId]);
    await client.query("COMMIT");
    await logAudit({ actorId: admin.id, action: "on_call_schedule.create", targetType: "on_call_schedule", targetId: id, detail: { name: v.name, rotation: v.rotation, participants: v.participants.length } });
    return NextResponse.json({ id, icalToken: token }, { status: 201 });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const code = (error as { code?: string }).code;
    if (code === "23505") return NextResponse.json({ error: "A schedule with that name already exists." }, { status: 409 });
    if (code === "23503") return NextResponse.json({ error: "A participant no longer exists." }, { status: 400 });
    throw error;
  } finally { client.release(); }
}
