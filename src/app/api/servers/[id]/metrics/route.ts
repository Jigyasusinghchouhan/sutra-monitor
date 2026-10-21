import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import type { MetricPoint, MetricsDto } from "@/lib/api-types";

export const runtime = "nodejs";
// range -> [window seconds, bucket seconds]
const RANGES: Record<string, [number, number]> = { "1H": [3600, 60], "6H": [6 * 3600, 300], "24H": [86400, 900], "7D": [7 * 86400, 3600], "30D": [30 * 86400, 6 * 3600] };

function point(percent: number | null, t: { warning: number; critical: number }): MetricPoint {
  const status = percent === null ? "unknown" : percent >= t.critical ? "critical" : percent >= t.warning ? "warning" : "ok";
  return { percent, status, warningAt: t.warning, criticalAt: t.critical };
}

/** Current CPU / memory / disk with ok|warning|critical status (resource_thresholds) plus a bucketed trend. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("tv:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const range = (request.nextUrl.searchParams.get("range") ?? "1H").toUpperCase();
  const spec = RANGES[range];
  if (!spec) return fail("range must be 1H, 6H, 24H, 7D or 30D.");
  const [windowSec, bucketSec] = spec;

  const server = await db.query(`SELECT cpu_percent::float8 AS cpu, mem_percent::float8 AS mem, disk_percent::float8 AS disk FROM servers WHERE id = $1 AND revoked_at IS NULL`, [id]);
  if (server.rowCount !== 1) return fail("Server not found.", 404);
  const [thresholds, trend] = await Promise.all([
    db.query("SELECT metric, warning_pct::float8 AS warning, critical_pct::float8 AS critical FROM resource_thresholds"),
    db.query(
      `SELECT to_timestamp(floor(extract(epoch FROM recorded_at) / $3) * $3) AS at, avg(cpu_percent)::float8 AS "cpuPercent", avg(mem_percent)::float8 AS "memPercent", avg(disk_percent)::float8 AS "diskPercent"
       FROM server_resource_metrics WHERE server_id = $1 AND recorded_at > now() - ($2 * interval '1 second') GROUP BY 1 ORDER BY 1`,
      [id, windowSec, bucketSec]),
  ]);
  const t = new Map((thresholds.rows as Array<{ metric: string; warning: number; critical: number }>).map((r) => [r.metric, r]));
  const th = (metric: string) => t.get(metric) ?? { warning: 80, critical: 90 };
  const s = server.rows[0] as { cpu: number | null; mem: number | null; disk: number | null };
  const data: MetricsDto = {
    current: { cpu: point(s.cpu, th("cpu")), memory: point(s.mem, th("memory")), disk: point(s.disk, th("storage")) },
    trend: (trend.rows as MetricsDto["trend"]).map((r) => ({ ...r, cpuPercent: round(r.cpuPercent), memPercent: round(r.memPercent), diskPercent: round(r.diskPercent) })),
  };
  return ok(data);
}
const round = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
