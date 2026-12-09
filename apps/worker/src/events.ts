import type { PoolClient } from "pg";

export type StatusEventType =
  | "server.health_changed" | "agent.connected" | "agent.disconnected" | "service.failed" | "service.recovered"
  | "docker.failed" | "docker.recovered" | "incident.created" | "incident.auto_resolved" | "incident.resolved";

type Runner = Pick<PoolClient, "query">;

/** Appends to the real-time feed (status_events). Best effort: a failed insert must never roll back or fail incident handling —
 * but inside a transaction a failed statement aborts it, so the insert runs under a savepoint. */
export async function recordEvent(client: Runner, event: { type: StatusEventType; serverId: string | null; subject?: string | null; detail?: string | null }, inTransaction = false) {
  try {
    if (inTransaction) await client.query("SAVEPOINT status_event");
    await client.query("INSERT INTO status_events (type, server_id, subject, detail) VALUES ($1, $2, $3, $4)", [event.type, event.serverId, event.subject?.slice(0, 300) ?? null, event.detail?.slice(0, 1000) ?? null]);
    if (inTransaction) await client.query("RELEASE SAVEPOINT status_event");
  } catch {
    if (inTransaction) await client.query("ROLLBACK TO SAVEPOINT status_event").catch(() => undefined);
  }
}
