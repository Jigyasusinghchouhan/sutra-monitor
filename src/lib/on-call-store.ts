import { db } from "@/lib/db";
import type { OnCallOverride, OnCallSchedule } from "../../apps/worker/src/on-call-rotation";

export type ScheduleRecord = OnCallSchedule & { id: string; name: string; hasIcalToken: boolean };
type Row = { id: string; name: string; timezone: string; rotation: "daily" | "weekly"; handoff_time: string; handoff_weekday: number; anchor_date: string; ical_token_hash: string | null; participants: string[] | null };

const SELECT = `SELECT s.id, s.name, s.timezone, s.rotation, s.handoff_time, s.handoff_weekday, to_char(s.anchor_date, 'YYYY-MM-DD') AS anchor_date, s.ical_token_hash,
  (SELECT array_agg(p.admin_id::text ORDER BY p.position) FROM on_call_participants p WHERE p.schedule_id = s.id) AS participants
  FROM on_call_schedules s`;

const toRecord = (r: Row): ScheduleRecord => ({ id: r.id, name: r.name, timezone: r.timezone, rotation: r.rotation, handoffTime: r.handoff_time, handoffWeekday: r.handoff_weekday, anchorDate: r.anchor_date, participants: r.participants ?? [], hasIcalToken: r.ical_token_hash !== null });

export async function listSchedules(): Promise<ScheduleRecord[]> {
  return (await db.query(`${SELECT} ORDER BY lower(s.name)`)).rows.map((r) => toRecord(r as Row));
}
export async function getSchedule(id: string): Promise<(ScheduleRecord & { icalTokenHash: string | null }) | null> {
  const r = (await db.query(`${SELECT} WHERE s.id = $1`, [id])).rows[0] as Row | undefined;
  return r ? { ...toRecord(r), icalTokenHash: r.ical_token_hash } : null;
}
export async function loadOverrides(scheduleId: string | null, from: Date, to: Date): Promise<Array<OnCallOverride & { scheduleId: string; reason: string | null }>> {
  const r = await db.query(
    `SELECT id, schedule_id, admin_id, starts_at, ends_at, created_at, reason FROM on_call_overrides
     WHERE ($1::uuid IS NULL OR schedule_id = $1) AND ends_at > $2 AND starts_at < $3 ORDER BY starts_at`, [scheduleId, from, to]);
  return r.rows.map((o) => ({ id: o.id, scheduleId: o.schedule_id, userId: o.admin_id, startsAt: o.starts_at, endsAt: o.ends_at, createdAt: o.created_at, reason: o.reason }));
}
