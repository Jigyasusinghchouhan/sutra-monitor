import { db } from "@/lib/db";

export async function fetchSlaTarget(): Promise<number> {
  const result = await db.query(`SELECT target_pct::float8 AS "targetPct" FROM sla_settings WHERE id = true`);
  return result.rows[0]?.targetPct ?? 99.99;
}

export async function updateSlaTarget(targetPct: number, adminId: string): Promise<number> {
  const result = await db.query(
    `UPDATE sla_settings SET target_pct = $1, updated_at = now(), updated_by = $2 WHERE id = true
     RETURNING target_pct::float8 AS "targetPct"`,
    [targetPct, adminId],
  );
  cached = null; // so the next read picks up the new target immediately instead of waiting out the cache TTL
  return result.rows[0].targetPct;
}

type UptimeOverview = Awaited<ReturnType<typeof computeUptimeOverview>>;

// check_results is append-only and grows fast (every agent-evaluated check posts on every
// heartbeat) — this aggregation was observed taking 40+ seconds once the table passed ~1.6M rows,
// and every page that shows uptime (Uptime, Websites, Overview) auto-refreshes every 15s. Without
// this cache, a handful of people with those pages open can fully exhaust the DB pool (5
// connections) and stall the entire app, not just the uptime views. The in-flight guard also
// prevents a "cache stampede" — concurrent callers during a cache miss share one query run instead
// of each starting their own.
const CACHE_TTL_MS = 30_000;
let cached: { data: UptimeOverview; expiresAt: number } | null = null;
let inFlight: Promise<UptimeOverview> | null = null;

export async function fetchUptimeOverview(): Promise<UptimeOverview> {
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  if (inFlight) return inFlight;
  inFlight = computeUptimeOverview()
    .then((data) => {
      cached = { data, expiresAt: Date.now() + CACHE_TTL_MS };
      inFlight = null;
      return data;
    })
    .catch((error) => {
      inFlight = null;
      throw error;
    });
  return inFlight;
}

async function computeUptimeOverview() {
  const checksResult = await db.query(`
    SELECT c.id, c.name, c.check_type AS "checkType", s.display_name AS "serverName",
      latest.status AS "latestStatus"
    FROM checks c
    LEFT JOIN servers s ON s.id = c.server_id
    LEFT JOIN LATERAL (
      SELECT status FROM check_results r WHERE r.check_id = c.id ORDER BY received_at DESC LIMIT 1
    ) latest ON true
    WHERE c.archived_at IS NULL
    ORDER BY c.created_at DESC
  `);

  // Read the hourly rollups (maintained by the worker), not raw results: constant-size regardless of
  // how many results exist, and it survives raw-result retention. GROUPING SETS gives daily-per-check,
  // overall-per-check and fleet-overall in one pass.
  const aggregateResult = await db.query(`
    SELECT check_id AS "checkId",
      CASE WHEN GROUPING(date_trunc('day', bucket)) = 0 THEN to_char(date_trunc('day', bucket), 'YYYY-MM-DD') END AS day,
      (sum(ok_count)::float8 / NULLIF(sum(ok_count + fail_count + unknown_count), 0)::float8 * 100) AS "uptimePct"
    FROM check_result_hourly
    WHERE bucket > now() - interval '30 days'
    GROUP BY GROUPING SETS ((check_id, date_trunc('day', bucket)), (check_id), ())
  `);

  const incidentsResult = await db.query(`
    SELECT count(*)::int AS count FROM incidents WHERE opened_at >= date_trunc('month', now())
  `);

  const dailyByCheck = new Map<string, Map<string, number>>();
  const overallByCheck = new Map<string, number>();
  let fleetUptimePct: number | null = null;
  for (const row of aggregateResult.rows as Array<{ checkId: string | null; day: string | null; uptimePct: number }>) {
    if (row.checkId === null) { fleetUptimePct = row.uptimePct; continue; }
    if (row.day === null) { overallByCheck.set(row.checkId, row.uptimePct); continue; }
    if (!dailyByCheck.has(row.checkId)) dailyByCheck.set(row.checkId, new Map());
    dailyByCheck.get(row.checkId)!.set(row.day, row.uptimePct);
  }

  const days: string[] = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }

  const checks = checksResult.rows.map((c) => {
    const dayMap = dailyByCheck.get(c.id);
    return {
      ...c,
      uptimePct: overallByCheck.get(c.id) ?? null,
      history: days.map((day) => dayMap?.get(day) ?? null),
    };
  });

  return {
    targetPct: await fetchSlaTarget(),
    fleetUptimePct,
    incidentsThisMonth: incidentsResult.rows[0]?.count ?? 0,
    checks,
  };
}
