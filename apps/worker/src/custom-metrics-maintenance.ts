import type { Pool } from "pg";

// Retention for custom metric points (raw, indexed by (series_id, ts)). Bounded batches so a backlog never monopolises the worker.
const days = Math.min(365, Math.max(1, Number(process.env.METRICS_RETENTION_DAYS ?? 14) || 14));

export async function applyMetricsRetention(pool: Pool) {
  let points = 0;
  for (let i = 0; i < 200; i++) {
    const r = await pool.query(
      `DELETE FROM custom_metric_points WHERE ctid IN (SELECT ctid FROM custom_metric_points WHERE ts < now() - make_interval(days => $1) LIMIT 10000)`,
      [days],
    );
    points += r.rowCount ?? 0;
    if ((r.rowCount ?? 0) < 10000) break;
  }
  // Series with no recent data (and therefore no points left) are removed so stale names disappear from the explorer.
  const series = await pool.query(`DELETE FROM custom_metric_series WHERE (last_at IS NULL OR last_at < now() - make_interval(days => $1)) AND created_at < now() - make_interval(days => $1)`, [days]);
  return { points, series: series.rowCount ?? 0, retentionDays: days };
}
