import { db } from "@/lib/db";

export type EventItem = {
  id: string;
  type: "incident" | "incident_resolved" | "server" | "config";
  label: string;
  detail: string;
  at: string;
};

export async function fetchRecentEvents(limit = 40): Promise<EventItem[]> {
  const [incidentsOpened, incidentsResolved, servers, checks] = await Promise.all([
    db.query(`
      SELECT i.id, c.name AS "checkName", i.summary, i.opened_at AS at
      FROM incidents i JOIN checks c ON c.id = i.check_id
      ORDER BY i.opened_at DESC LIMIT $1
    `, [limit]),
    db.query(`
      SELECT i.id, c.name AS "checkName", i.resolved_at AS at
      FROM incidents i JOIN checks c ON c.id = i.check_id
      WHERE i.resolved_at IS NOT NULL
      ORDER BY i.resolved_at DESC LIMIT $1
    `, [limit]),
    db.query(`SELECT id, display_name AS name, hostname, created_at AS at FROM servers ORDER BY created_at DESC LIMIT $1`, [limit]),
    db.query(`SELECT id, name, check_type AS "checkType", created_at AS at FROM checks ORDER BY created_at DESC LIMIT $1`, [limit]),
  ]);

  const events: EventItem[] = [
    ...incidentsOpened.rows.map((r) => ({ id: `incident-${r.id}`, type: "incident" as const, label: "Incident opened", detail: `${r.checkName}: ${r.summary}`, at: r.at })),
    ...incidentsResolved.rows.map((r) => ({ id: `resolved-${r.id}`, type: "incident_resolved" as const, label: "Incident resolved", detail: r.checkName, at: r.at })),
    ...servers.rows.map((r) => ({ id: `server-${r.id}`, type: "server" as const, label: "Server enrolled", detail: `${r.name} (${r.hostname})`, at: r.at })),
    ...checks.rows.map((r) => ({ id: `check-${r.id}`, type: "config" as const, label: "Check created", detail: `${r.name} (${r.checkType.replaceAll("_", " ")})`, at: r.at })),
  ];

  events.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  return events.slice(0, limit);
}
