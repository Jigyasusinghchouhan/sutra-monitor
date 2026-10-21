// "Is monitoring itself working?" — computed from the database, shared by the dashboard (/api/pipeline),
// the worker's external dead-man's-switch ping, and tests. Pure SQL, no side effects.
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, any>> }> }; // eslint-disable-line @typescript-eslint/no-explicit-any

export type PipelineStatus = {
  overall: "ok" | "degraded" | "stopped";
  reasons: string[];
  worker: { lastCycleAgeSec: number | null; healthy: boolean };
  agents: { live: number; stale: number; oldestHeartbeatAgeSec: number | null };
  notifications: { overdue: number; exhausted7d: number; skipped24h: number };
  results: { lastResultAgeSec: number | null };
  systemAlerts: Array<{ kind: string; message: string }>;
};

const WORKER_STALE_SEC = Number(process.env.MONITOR_PIPELINE_WORKER_STALE_SEC ?? 120);

export async function getPipelineStatus(db: Queryable): Promise<PipelineStatus> {
  const [worker, agents, notifications, results, alerts] = await Promise.all([
    db.query("SELECT EXTRACT(EPOCH FROM (now() - last_cycle_at))::int AS age FROM worker_health WHERE id = true"),
    db.query(`SELECT count(*) FILTER (WHERE status = 'active')::int AS live, count(*) FILTER (WHERE status = 'stale')::int AS stale,
                     EXTRACT(EPOCH FROM (now() - min(last_heartbeat) FILTER (WHERE status IN ('active', 'stale'))))::int AS oldest
              FROM servers WHERE revoked_at IS NULL`),
    db.query(`SELECT count(*) FILTER (WHERE status IN ('pending', 'retrying', 'sending') AND next_attempt_at < now() - interval '5 minutes')::int AS overdue,
                     count(*) FILTER (WHERE status = 'exhausted' AND created_at > now() - interval '7 days')::int AS exhausted,
                     count(*) FILTER (WHERE status = 'skipped' AND created_at > now() - interval '24 hours')::int AS skipped
              FROM notifications`),
    db.query("SELECT EXTRACT(EPOCH FROM (now() - max(received_at)))::int AS age FROM check_results WHERE received_at > now() - interval '1 day'"),
    db.query("SELECT kind, message FROM system_alerts WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 20"),
  ]);

  const lastCycleAgeSec: number | null = worker.rows[0]?.age ?? null;
  const workerHealthy = lastCycleAgeSec !== null && lastCycleAgeSec <= WORKER_STALE_SEC;
  const a = agents.rows[0] ?? { live: 0, stale: 0, oldest: null };
  const n = notifications.rows[0] ?? { overdue: 0, exhausted: 0, skipped: 0 };
  const lastResultAgeSec: number | null = results.rows[0]?.age ?? null;

  const reasons: string[] = [];
  let overall: PipelineStatus["overall"] = "ok";
  if (!workerHealthy) {
    overall = "stopped";
    reasons.push(lastCycleAgeSec === null ? "The worker has never reported a cycle: alerts are NOT being evaluated." : `The worker has not completed a cycle in ${Math.round(lastCycleAgeSec / 60)} min: alerts are NOT being evaluated.`);
  }
  if (a.stale > 0) { if (overall === "ok") overall = "degraded"; reasons.push(`${a.stale} agent(s) are not reporting (stale).`); }
  if (n.overdue > 0) { if (overall === "ok") overall = "degraded"; reasons.push(`${n.overdue} notification(s) are overdue for delivery.`); }
  if (n.exhausted > 0) { if (overall === "ok") overall = "degraded"; reasons.push(`${n.exhausted} notification(s) failed permanently and need a manual retry.`); }
  if (a.live > 0 && lastResultAgeSec !== null && lastResultAgeSec > 900) { if (overall === "ok") overall = "degraded"; reasons.push("No check results have been received for over 15 minutes."); }
  if (alerts.rows.length > 0 && overall === "ok") overall = "degraded";

  return {
    overall, reasons,
    worker: { lastCycleAgeSec, healthy: workerHealthy },
    agents: { live: a.live, stale: a.stale, oldestHeartbeatAgeSec: a.oldest },
    notifications: { overdue: n.overdue, exhausted7d: n.exhausted, skipped24h: n.skipped },
    results: { lastResultAgeSec },
    systemAlerts: alerts.rows as PipelineStatus["systemAlerts"],
  };
}
