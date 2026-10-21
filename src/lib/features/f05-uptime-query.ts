import type { PoolClient } from "pg";
import type { UptimePoint, UptimeStrips } from "./f05-uptime";

/** Same shape lib/server-config.ts uses: accepts the app pool (`db`), a test Pool or a transaction client. */
type Queryable = Pick<PoolClient, "query">;

/**
 * Per-hour ok % for every (non-archived) check of ONE server, read from the hourly rollups (check_result_hourly,
 * maintained by the worker's rollupHourly) — never from raw results, so it stays cheap however many results exist.
 *
 * generate_series builds the full window (current hour and the `hours - 1` before it), so an hour with no rollup row
 * comes back with okPct = null. Buckets use the same plain `date_trunc('hour', …)` the worker writes them with, so
 * both sides agree on the DB session time zone.
 *
 * okPct = ok / (ok + fail + unknown) × 100 — the same definition as src/lib/uptime.ts.
 */
export const UPTIME_STRIPS_SQL = `
  WITH hours AS (
    SELECT generate_series(
      date_trunc('hour', now()) - ($2::int - 1) * interval '1 hour',
      date_trunc('hour', now()),
      interval '1 hour'
    ) AS hour
  )
  SELECT c.id AS "checkId",
         h.hour AS hour,
         (r.ok_count::float8 / NULLIF(r.ok_count + r.fail_count + r.unknown_count, 0)::float8 * 100) AS "okPct",
         COALESCE(r.ok_count + r.fail_count + r.unknown_count, 0)::int AS samples
  FROM checks c
  CROSS JOIN hours h
  LEFT JOIN check_result_hourly r ON r.check_id = c.id AND r.bucket = h.hour
  WHERE c.server_id = $1 AND c.archived_at IS NULL
  ORDER BY c.id, h.hour`;

type Row = { checkId: string; hour: Date | string; okPct: number | null; samples: number };

/** `hours` must already be clamped (clampHours) and `serverId` a validated uuid. Unknown server → {}. */
export async function fetchUptimeStrips(client: Queryable, serverId: string, hours: number): Promise<UptimeStrips> {
  const result = await client.query(UPTIME_STRIPS_SQL, [serverId, hours]);
  const out: UptimeStrips = {};
  for (const row of result.rows as Row[]) {
    const point: UptimePoint = {
      hour: new Date(row.hour).toISOString(),
      okPct: row.okPct === null ? null : Math.round(Number(row.okPct) * 100) / 100,
      samples: Number(row.samples),
    };
    (out[row.checkId] ??= []).push(point);
  }
  return out;
}
