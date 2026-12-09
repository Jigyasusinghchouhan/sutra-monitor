// F06 — SQL for GET /api/servers/[id]/timeline. Reads four sources for ONE server, each capped at `limit`, and merges
// them newest-first with the pure mappers in ./f06-timeline.ts. Tables (db/migrations):
//   status_events  (038) id, at, type, server_id, subject, detail        — service/docker failed|recovered, agent connected|disconnected
//   incidents      (001, 020 resolved_by, 036 auto_resolved) via checks.server_id — opened / acknowledged / (auto-)resolved
//   agent_commands (026, 029 in_progress, 035 restart_pm2)               — restart requests
//   audit_log      (001) target_type 'server' = this server, or 'check' = one of its checks — monitoring toggles, config changes
import { db } from "@/lib/db";
import { buildTimeline, TIMELINE_STATUS_EVENT_TYPES } from "./f06-timeline";
import type { RawAuditRow, RawCommandRow, RawIncidentEventRow, RawStatusEventRow, TimelineResponse } from "./f06-types";

export const STATUS_EVENTS_SQL = `
  SELECT e.id::text AS id, e.at, e.type, e.subject, e.detail
  FROM status_events e
  WHERE e.server_id = $1 AND e.type = ANY($3::text[])
  ORDER BY e.at DESC, e.id DESC
  LIMIT $2`;

/** One incident yields up to three rows (opened, acknowledged, resolved); the resolved row is auto_resolved when the worker closed it. */
export const INCIDENTS_SQL = `
  SELECT i.id::text AS "incidentId", ev.kind, ev.at, c.name AS "checkName", i.severity, i.summary, a.email AS "actorEmail"
  FROM incidents i
  JOIN checks c ON c.id = i.check_id
  CROSS JOIN LATERAL (VALUES
    ('incident.opened', i.opened_at, NULL::uuid),
    ('incident.acknowledged', i.acknowledged_at, i.acknowledged_by),
    (CASE WHEN i.auto_resolved THEN 'incident.auto_resolved' ELSE 'incident.resolved' END, i.resolved_at, i.resolved_by)
  ) AS ev(kind, at, actor_id)
  LEFT JOIN admins a ON a.id = ev.actor_id
  WHERE c.server_id = $1 AND ev.at IS NOT NULL
  ORDER BY ev.at DESC
  LIMIT $2`;

export const COMMANDS_SQL = `
  SELECT ac.id::text AS id, ac.requested_at AS at, ac.command_type AS "commandType", ac.target, ac.status,
         ac.completed_at AS "completedAt", ac.result_detail AS "resultDetail", a.email AS "actorEmail"
  FROM agent_commands ac
  LEFT JOIN admins a ON a.id = ac.requested_by
  WHERE ac.server_id = $1
  ORDER BY ac.requested_at DESC
  LIMIT $2`;

/** agent.restart is skipped: every one has a matching agent_commands row, which carries the outcome too. */
export const AUDIT_SQL = `
  SELECT l.id::text AS id, l.created_at AS at, l.action, l.target_type AS "targetType", l.target_id::text AS "targetId",
         l.detail, a.email AS "actorEmail", c.name AS "checkName"
  FROM audit_log l
  LEFT JOIN checks c ON l.target_type = 'check' AND c.id = l.target_id
  LEFT JOIN admins a ON a.id = l.actor_id
  WHERE ((l.target_type = 'server' AND l.target_id = $1) OR (l.target_type = 'check' AND c.server_id = $1))
    AND l.action <> 'agent.restart'
  ORDER BY l.created_at DESC
  LIMIT $2`;

export type TimelineOptions = {
  /** audit:read holders see audit_log rows, who did what, and command output; everyone else gets the operational events only. */
  privileged: boolean;
};

/** null when the server does not exist. */
export async function loadServerTimeline(serverId: string, limit: number, options: TimelineOptions): Promise<TimelineResponse | null> {
  const exists = await db.query("SELECT 1 FROM servers WHERE id = $1", [serverId]);
  if (exists.rowCount !== 1) return null;

  const [statusEvents, incidents, commands, audit] = await Promise.all([
    db.query(STATUS_EVENTS_SQL, [serverId, limit, TIMELINE_STATUS_EVENT_TYPES]),
    db.query(INCIDENTS_SQL, [serverId, limit]),
    db.query(COMMANDS_SQL, [serverId, limit]),
    options.privileged ? db.query(AUDIT_SQL, [serverId, limit]) : Promise.resolve({ rows: [] as unknown[] }),
  ]);

  const redact = <T extends { actorEmail: string | null }>(r: T): T => (options.privileged ? r : { ...r, actorEmail: null });
  const events = buildTimeline({
    statusEvents: statusEvents.rows as RawStatusEventRow[],
    incidents: (incidents.rows as RawIncidentEventRow[]).map(redact),
    commands: (commands.rows as RawCommandRow[]).map((r) => (options.privileged ? r : { ...r, actorEmail: null, resultDetail: null })),
    audit: audit.rows as RawAuditRow[],
  }, serverId, limit);
  return { events, limit };
}
