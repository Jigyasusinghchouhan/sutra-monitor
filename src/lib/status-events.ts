import { db } from "@/lib/db";
import type { StatusEventDto, StatusEventType } from "@/lib/api-types";

type Runner = { query: (text: string, params?: unknown[]) => Promise<unknown> };

/** Appends one row to the real-time feed (read by /api/stream and /api/changes). Never throws: a missed event must not fail the caller. */
export async function recordStatusEvent(event: { type: StatusEventType; serverId: string | null; subject?: string | null; detail?: string | null }, runner: Runner = db) {
  try {
    await runner.query("INSERT INTO status_events (type, server_id, subject, detail) VALUES ($1, $2, $3, $4)", [event.type, event.serverId, event.subject?.slice(0, 300) ?? null, event.detail?.slice(0, 1000) ?? null]);
  } catch { /* best effort */ }
}

export async function eventsSince(since: number, limit = 200): Promise<StatusEventDto[]> {
  const r = await db.query(
    `SELECT e.id::int AS id, e.at, e.type, e.server_id AS "serverId", s.display_name AS "serverName", e.subject, e.detail
     FROM status_events e LEFT JOIN servers s ON s.id = e.server_id WHERE e.id > $1 ORDER BY e.id ASC LIMIT $2`, [since, limit]);
  return r.rows as StatusEventDto[];
}

export async function latestEventId(): Promise<number> {
  const r = await db.query("SELECT COALESCE(max(id), 0)::int AS id FROM status_events");
  return r.rows[0].id as number;
}
