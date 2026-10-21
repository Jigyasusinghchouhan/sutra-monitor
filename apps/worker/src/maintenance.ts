import type { Pool } from "pg";

// Background data lifecycle: partition upkeep, hourly rollups, retention. Everything here is
// idempotent and safe to run from a single worker; every failure is logged AND raised as a visible
// system alert by the caller, never swallowed.

export const RETENTION = {
  rawResultsDays: Number(process.env.RETENTION_RAW_RESULTS_DAYS ?? 3),
  rollupDays: Number(process.env.RETENTION_ROLLUP_DAYS ?? 400),
  resultKeysDays: 3,
  ephemeralDays: 7,
  notificationsDays: Number(process.env.RETENTION_NOTIFICATIONS_DAYS ?? 180),
  resolvedIncidentsDays: Number(process.env.RETENTION_INCIDENTS_DAYS ?? 730),
  auditLogDays: Math.max(400, Number(process.env.RETENTION_AUDIT_DAYS ?? 400)), // the DB trigger refuses earlier purges
  loginAttemptsDays: Number(process.env.RETENTION_LOGIN_ATTEMPTS_DAYS ?? 30),
  statusEventsDays: 7,
  metricsDays: Number(process.env.RETENTION_METRICS_DAYS ?? 30),
};

async function isPartitioned(pool: Pool): Promise<boolean> {
  const r = await pool.query("SELECT value FROM maintenance_state WHERE name = 'check_results_partitioned'");
  return r.rows[0]?.value === "true";
}

async function setAlert(pool: Pool, kind: string, message: string, detail: unknown, active: boolean) {
  if (active) {
    await pool.query(
      `INSERT INTO system_alerts (kind, message, detail) VALUES ($1, $2, $3) ON CONFLICT (kind) WHERE resolved_at IS NULL DO UPDATE SET message = EXCLUDED.message, detail = EXCLUDED.detail`,
      [kind, message, JSON.stringify(detail ?? {})],
    );
  } else {
    await pool.query("UPDATE system_alerts SET resolved_at = now() WHERE kind = $1 AND resolved_at IS NULL", [kind]);
  }
}

/** Keeps daily partitions pre-created 7 days ahead and raises an alert if rows ever land in DEFAULT. */
export async function maintainPartitions(pool: Pool) {
  if (!(await isPartitioned(pool))) return { skipped: "not partitioned yet" };
  const created = await pool.query("SELECT ensure_result_partitions('check_results'::regclass, CURRENT_DATE - 1, CURRENT_DATE + 7) AS n");
  const stray = await pool.query("SELECT count(*)::int AS n FROM ONLY check_results_v2_default");
  await setAlert(pool, "check_results_default_partition", "Rows are landing in the DEFAULT check_results partition: daily partition creation is failing.", { rows: stray.rows[0].n }, stray.rows[0].n > 0);
  return { created: created.rows[0].n, strayRows: stray.rows[0].n };
}

/** Recomputes hourly buckets from raw results. The trailing window is always recomputed (late/out-of-order
 * results can land up to an hour back); older history is filled from a watermark in bounded chunks,
 * so a first run over millions of rows is spread across cycles instead of one huge query. */
export async function rollupHourly(pool: Pool) {
  const state = await pool.query("SELECT value FROM maintenance_state WHERE name = 'rollup_watermark'");
  const now = await pool.query("SELECT date_trunc('hour', now()) AS h");
  const currentHour: Date = now.rows[0].h;
  const trailingStart = new Date(currentHour.getTime() - 3 * 3600_000);

  let from: Date;
  if (state.rows[0]) {
    from = new Date(Math.min(new Date(state.rows[0].value).getTime(), trailingStart.getTime()));
  } else {
    const min = await pool.query("SELECT date_trunc('hour', min(received_at)) AS m FROM check_results");
    from = min.rows[0].m ?? trailingStart;
  }
  // bounded chunk: at most 48h of history per run
  const to = new Date(Math.min(from.getTime() + 48 * 3600_000, currentHour.getTime() + 3600_000));

  await pool.query(
    `INSERT INTO check_result_hourly (check_id, bucket, ok_count, fail_count, unknown_count, latency_sum, latency_count)
     SELECT check_id, date_trunc('hour', received_at),
            count(*) FILTER (WHERE status = 'ok'), count(*) FILTER (WHERE status = 'fail'), count(*) FILTER (WHERE status = 'unknown'),
            COALESCE(sum(latency_ms), 0), count(latency_ms)
     FROM check_results WHERE received_at >= $1 AND received_at < $2
     GROUP BY check_id, date_trunc('hour', received_at)
     ON CONFLICT (check_id, bucket) DO UPDATE SET ok_count = EXCLUDED.ok_count, fail_count = EXCLUDED.fail_count, unknown_count = EXCLUDED.unknown_count,
       latency_sum = EXCLUDED.latency_sum, latency_count = EXCLUDED.latency_count`,
    [from, to],
  );
  // Only advance the watermark past hours that are closed (and keep recomputing the trailing window).
  const advanceTo = new Date(Math.min(to.getTime(), currentHour.getTime()));
  await pool.query(
    `INSERT INTO maintenance_state (name, value) VALUES ('rollup_watermark', $1) ON CONFLICT (name) DO UPDATE SET value = $1, updated_at = now()`,
    [advanceTo.toISOString()],
  );
  return { from: from.toISOString(), to: to.toISOString() };
}

// `key` must be unique within the table: ctid is only unique per physical partition, so partitioned
// tables must use a real column (an earlier draft used ctid everywhere and could delete the wrong rows).
async function batchedDelete(pool: Pool, table: string, where: string, params: unknown[], limit = 5000, key = "ctid") {
  let total = 0;
  for (let i = 0; i < 400; i++) { // hard cap per run so a huge backlog never monopolises the worker
    const r = await pool.query(`DELETE FROM ${table} WHERE ${key} IN (SELECT ${key} FROM ${table} WHERE ${where} LIMIT ${limit})`, params);
    total += r.rowCount ?? 0;
    if ((r.rowCount ?? 0) < limit) break;
  }
  return total;
}

/** Drops whole raw-result partitions past retention (instant, no bloat); falls back to batched deletes pre-cutover. */
export async function applyRetention(pool: Pool) {
  const out: Record<string, number> = {};
  if (await isPartitioned(pool)) {
    const parts = await pool.query(
      `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
       WHERE p.relname = 'check_results' AND c.relname ~ '_p[0-9]{8}$'`,
    );
    const cutoff = new Date(Date.now() - RETENTION.rawResultsDays * 86400_000).toISOString().slice(0, 10).replace(/-/g, "");
    let dropped = 0;
    for (const { relname } of parts.rows as Array<{ relname: string }>) {
      const day = relname.slice(-8);
      if (day < cutoff) {
        // One transaction: a failure between DETACH and DROP must not leave an orphaned, never-retried table.
        const tx = await pool.connect();
        try {
          await tx.query("BEGIN");
          await tx.query(`ALTER TABLE check_results DETACH PARTITION ${relname}`);
          await tx.query(`DROP TABLE ${relname}`);
          await tx.query("COMMIT");
        } catch (error) { await tx.query("ROLLBACK").catch(() => undefined); throw error; } finally { tx.release(); }
        dropped += 1;
      }
    }
    out.partitionsDropped = dropped;
    // Anything that fell into the DEFAULT partition (late/odd timestamps) is not covered by partition drops.
    out.defaultPartitionRows = await batchedDelete(pool, "check_results_v2_default", `received_at < now() - interval '${RETENTION.rawResultsDays} days'`, []);
  } else {
    out.checkResults = await batchedDelete(pool, "check_results", `received_at < now() - interval '${RETENTION.rawResultsDays} days'`, [], 5000, "id");
  }
  out.resultKeys = await batchedDelete(pool, "check_result_keys", `first_seen_at < now() - interval '${RETENTION.resultKeysDays} days'`, []);
  out.rollups = await batchedDelete(pool, "check_result_hourly", `bucket < now() - interval '${RETENTION.rollupDays} days'`, []);
  out.logRequests = await batchedDelete(pool, "log_requests", `requested_at < now() - interval '${RETENTION.ephemeralDays} days'`, []);
  out.agentCommands = await batchedDelete(pool, "agent_commands", `requested_at < now() - interval '${RETENTION.ephemeralDays} days'`, []);
  out.notificationsOld = await batchedDelete(pool, "notifications", `created_at < now() - interval '${RETENTION.notificationsDays} days' AND status IN ('sent','skipped','exhausted')`, []);
  out.sessions = await batchedDelete(pool, "admin_sessions", `expires_at < now() - interval '1 day'`, []);
  out.loginAttempts = await batchedDelete(pool, "login_attempts", `attempted_at < now() - interval '${RETENTION.loginAttemptsDays} days'`, []);
  out.resourceMetrics = await batchedDelete(pool, "server_resource_metrics", `recorded_at < now() - interval '${RETENTION.metricsDays} days'`, []);
  out.auditLog = await batchedDelete(pool, "audit_log", `created_at < now() - interval '${RETENTION.auditLogDays} days'`, []);
  out.statusEvents = await batchedDelete(pool, "status_events", `at < now() - interval '${RETENTION.statusEventsDays} days'`, [], 5000, "id");
  out.systemAlerts = await batchedDelete(pool, "system_alerts", `resolved_at IS NOT NULL AND resolved_at < now() - interval '30 days'`, []);
  return out;
}
