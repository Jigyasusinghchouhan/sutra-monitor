// Escalation-policy steps that target "whoever is on call on schedule X". The person is resolved HERE, when the step comes due, from the
// schedule + overrides at that moment (never stored in the policy). Delivery reuses the personal email pipeline (subscriptions.ts): the
// on-call person must have a personal email in their alert preferences, otherwise the row is recorded as skipped with a visible reason.
import type { PoolClient } from "pg";
import { resolveOnCall, type OnCallOverride, type OnCallSchedule } from "./on-call-rotation.js";

type DueStep = { incidentId: string; stepOrder: number; delayMinutes: number; scheduleId: string };

const warned = new Set<string>();
function warnOnce(key: string, payload: Record<string, unknown>) {
  if (warned.has(key)) return;
  if (warned.size > 5000) warned.clear();
  warned.add(key);
  console.error(JSON.stringify(payload));
}

async function loadSchedule(client: PoolClient, id: string, at: Date): Promise<{ schedule: OnCallSchedule; overrides: OnCallOverride[] } | null> {
  const s = await client.query(
    `SELECT s.timezone, s.rotation, s.handoff_time, s.handoff_weekday, to_char(s.anchor_date, 'YYYY-MM-DD') AS anchor_date,
            COALESCE((SELECT array_agg(p.admin_id::text ORDER BY p.position) FROM on_call_participants p JOIN admins a ON a.id = p.admin_id AND a.is_active WHERE p.schedule_id = s.id), '{}') AS participants
     FROM on_call_schedules s WHERE s.id = $1`, [id]);
  const row = s.rows[0];
  if (!row) return null;
  const o = await client.query("SELECT id, admin_id, starts_at, ends_at, created_at FROM on_call_overrides WHERE schedule_id = $1 AND ends_at > $2 AND starts_at <= $2", [id, at]);
  return {
    schedule: { timezone: row.timezone, rotation: row.rotation, handoffTime: row.handoff_time, handoffWeekday: row.handoff_weekday, anchorDate: row.anchor_date, participants: row.participants },
    overrides: o.rows.map((r) => ({ id: r.id, userId: r.admin_id, startsAt: r.starts_at, endsAt: r.ends_at, createdAt: r.created_at })),
  };
}

/** Queues one personal email row per due on-call step (idempotent: the key has no person in it, so a step fires at most once per incident). */
export async function queueOnCallNotifications(client: PoolClient, now: Date = new Date()): Promise<number> {
  const due = await client.query(
    `SELECT i.id AS "incidentId", st.step_order AS "stepOrder", st.delay_minutes AS "delayMinutes", st.oncall_schedule_id AS "scheduleId"
     FROM incidents i
     JOIN checks c ON c.id = i.check_id AND c.archived_at IS NULL AND c.enabled = true AND c.paused_at IS NULL
     JOIN escalation_policies p ON p.enabled AND (p.server_id = c.server_id
          OR (p.server_id IS NULL AND NOT EXISTS (SELECT 1 FROM escalation_policies p2 WHERE p2.enabled AND p2.server_id = c.server_id)))
     JOIN escalation_steps st ON st.policy_id = p.id AND st.oncall_schedule_id IS NOT NULL
     WHERE i.status IN ('open', 'acknowledged') AND i.opened_at > now() - interval '7 days'
       AND i.opened_at <= now() - (st.delay_minutes * interval '1 minute')
       AND (st.delay_minutes = 0 OR i.status = 'open')
       AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.idempotency_key = 'email_user:oncall:' || i.id || ':' || st.step_order)`);
  let inserted = 0;
  const cache = new Map<string, Awaited<ReturnType<typeof loadSchedule>>>();
  for (const step of due.rows as DueStep[]) {
    if (!cache.has(step.scheduleId)) cache.set(step.scheduleId, await loadSchedule(client, step.scheduleId, now));
    const loaded = cache.get(step.scheduleId);
    const who = loaded ? resolveOnCall(loaded.schedule, loaded.overrides, now) : null;
    if (!who) {
      warnOnce(`${step.incidentId}:${step.stepOrder}`, { event: "on_call_nobody", incidentId: step.incidentId, step: step.stepOrder, scheduleId: step.scheduleId, detail: "No one is on call for this escalation step; nobody was notified by it." });
      continue;
    }
    const r = await client.query(
      `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, subscriber_id, message)
       VALUES ($1, 'email_user', $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [step.incidentId, step.delayMinutes === 0 ? "failure" : "escalation", `email_user:oncall:${step.incidentId}:${step.stepOrder}`, who.userId, `on-call step ${step.stepOrder}`]);
    inserted += r.rowCount ?? 0;
  }
  return inserted;
}
