import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

export type RollupPoint = { at: string; okPct: number | null; avgLatencyMs: number | null; samples: number };
export type ServerRollups = { hourly: RollupPoint[]; daily: RollupPoint[] };

export const clampDays = (raw: string | null | undefined): number => {
  const n = Number(raw);
  return Number.isFinite(n) && raw?.trim() ? Math.min(30, Math.max(1, Math.round(n))) : 30;
};

/** Server-wide (all non-archived checks) ok % and mean latency per hour and per day, from check_result_hourly. */
const sql = (unit: "hour" | "day") => `
  WITH buckets AS (
    SELECT generate_series(date_trunc('${unit}', now()) - ($2::int - 1) * interval '1 ${unit}', date_trunc('${unit}', now()), interval '1 ${unit}') AS at
  ), agg AS (
    SELECT date_trunc('${unit}', r.bucket) AS at,
           SUM(r.ok_count)::float8 AS ok, SUM(r.ok_count + r.fail_count + r.unknown_count)::float8 AS total,
           SUM(r.latency_sum)::float8 AS lsum, SUM(r.latency_count)::float8 AS lcount
    FROM check_result_hourly r JOIN checks c ON c.id = r.check_id
    WHERE c.server_id = $1 AND c.archived_at IS NULL AND r.bucket >= date_trunc('${unit}', now()) - ($2::int - 1) * interval '1 ${unit}'
    GROUP BY 1
  )
  SELECT b.at AS at, a.ok / NULLIF(a.total, 0) * 100 AS "okPct", a.lsum / NULLIF(a.lcount, 0) AS "avgLatencyMs", COALESCE(a.total, 0)::int AS samples
  FROM buckets b LEFT JOIN agg a ON a.at = b.at ORDER BY b.at`;

type Row = { at: Date | string; okPct: number | null; avgLatencyMs: number | null; samples: number };
const toPoints = (rows: Row[]): RollupPoint[] => rows.map((r) => ({
  at: new Date(r.at).toISOString(),
  okPct: r.okPct === null ? null : Math.round(Number(r.okPct) * 100) / 100,
  avgLatencyMs: r.avgLatencyMs === null ? null : Math.round(Number(r.avgLatencyMs)),
  samples: Number(r.samples),
}));

export async function fetchServerRollups(client: Queryable, serverId: string, days: number): Promise<ServerRollups> {
  const [h, d] = await Promise.all([client.query(sql("hour"), [serverId, 24]), client.query(sql("day"), [serverId, days])]);
  return { hourly: toPoints(h.rows as Row[]), daily: toPoints(d.rows as Row[]) };
}
