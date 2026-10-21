import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { failFrom, ok } from "@/lib/api-response";
import { fetchServerSummaries } from "@/lib/server-summary";
import { getPipelineStatus } from "../../../../../apps/worker/src/pipeline-status";
import type { DashboardSummaryDto } from "@/lib/api-types";

export const runtime = "nodejs";

/** The Dashboard page's top cards in one call. "Today" = since 00:00 UTC. */
// Every open tab asks for this on each live update; computing it is ~10 queries on a 5-connection pool. Share one
// computation for a few seconds (single-flight). Skipped under test so DB tests always see their own writes.
const CACHE_MS = 5000;
let cached: { at: number; promise: Promise<DashboardSummaryDto> } | null = null;

export async function GET() {
  const authz = await authorize("tv:read"); if ("error" in authz) return failFrom(authz.error);
  if (process.env.NODE_ENV === "test") return ok(await compute());
  if (!cached || Date.now() - cached.at > CACHE_MS) {
    const promise = compute();
    const entry = { at: Date.now(), promise };
    cached = entry;
    promise.catch(() => { if (cached === entry) cached = null; });
  }
  return ok(await cached.promise);
}

async function compute(): Promise<DashboardSummaryDto> {
  const [servers, incidents, checks, notifications, pipeline, incTrend, failTrend, eventsTrend] = await Promise.all([
    fetchServerSummaries(),
    db.query(`SELECT count(*) FILTER (WHERE status IN ('open', 'acknowledged'))::int AS open,
                     count(*) FILTER (WHERE status IN ('open', 'acknowledged') AND severity = 'critical')::int AS critical,
                     count(*) FILTER (WHERE status = 'resolved' AND auto_resolved AND resolved_at >= date_trunc('day', now()))::int AS "autoResolvedToday",
                     count(*) FILTER (WHERE status = 'resolved' AND NOT auto_resolved AND resolved_at >= date_trunc('day', now()))::int AS "resolvedToday"
              FROM incidents`),
    db.query(`SELECT count(*)::int AS total,
                     count(*) FILTER (WHERE c.enabled AND c.paused_at IS NULL AND r.status = 'ok')::int AS passing,
                     count(*) FILTER (WHERE c.enabled AND c.paused_at IS NULL AND r.status = 'fail')::int AS failing,
                     count(*) FILTER (WHERE NOT c.enabled OR c.paused_at IS NOT NULL)::int AS disabled
              FROM checks c LEFT JOIN LATERAL (SELECT status FROM check_results x WHERE x.check_id = c.id ORDER BY received_at DESC LIMIT 1) r ON true
              WHERE c.archived_at IS NULL AND c.check_type <> 'agent_heartbeat'`),
    db.query(`SELECT count(*) FILTER (WHERE status IN ('exhausted', 'failed') AND created_at > now() - interval '24 hours')::int AS "failedLast24h",
                     count(*) FILTER (WHERE status IN ('pending', 'retrying', 'sending'))::int AS pending
              FROM notifications WHERE channel <> 'dashboard'`),
    getPipelineStatus(db),
    db.query(`SELECT floor(extract(epoch from (now() - opened_at)) / 3600)::int as hours_ago, count(*)::int as count
              FROM incidents
              WHERE opened_at >= now() - interval '24 hours'
              GROUP BY 1`).catch(() => ({ rows: [] as Array<{ hours_ago: number; count: number }> })),
    db.query(`SELECT floor(extract(epoch from (now() - received_at)) / 3600)::int as hours_ago, count(*)::int as count
              FROM check_results
              WHERE status = 'fail' AND received_at >= now() - interval '24 hours'
              GROUP BY 1`).catch(() => ({ rows: [] as Array<{ hours_ago: number; count: number }> })),
    db.query(`SELECT floor(extract(epoch from (now() - at)) / 3600)::int as hours_ago, type, count(*)::int as count
              FROM status_events
              WHERE at >= now() - interval '24 hours'
              GROUP BY 1, 2`).catch(() => ({ rows: [] as Array<{ hours_ago: number; type: string; count: number }> })),
  ]);

  const to24hBuckets = (rows: Array<{ hours_ago: number; count: number }>): number[] => {
    const arr = new Array<number>(24).fill(0);
    for (const r of rows) {
      const idx = 23 - Number(r.hours_ago);
      if (idx >= 0 && idx < 24) arr[idx] += Number(r.count);
    }
    return arr;
  };

  const agentOffRows = eventsTrend.rows.filter((r) => r.type === "agent.disconnected").map((r) => ({ hours_ago: r.hours_ago, count: r.count }));
  const healthChangedRows = eventsTrend.rows.filter((r) => r.type === "server.health_changed").map((r) => ({ hours_ago: r.hours_ago, count: r.count }));

  const count = <T,>(rows: T[], pred: (row: T) => boolean) => rows.filter(pred).length;
  const data: DashboardSummaryDto = {
    servers: {
      total: servers.length, healthy: count(servers, (s) => s.healthStatus === "healthy"), unhealthy: count(servers, (s) => s.healthStatus === "unhealthy"), unknown: count(servers, (s) => s.healthStatus === "unknown"),
      aws: count(servers, (s) => s.environment === "aws"), onPrem: count(servers, (s) => s.environment === "on_prem"),
    },
    agents: { total: servers.length, connected: count(servers, (s) => s.agentStatus === "connected"), stale: count(servers, (s) => s.agentStatus === "stale"), offline: count(servers, (s) => s.agentStatus === "offline") },
    incidents: incidents.rows[0], checks: checks.rows[0], notifications: notifications.rows[0],
    pipeline: { status: pipeline.overall, reasons: pipeline.reasons },
    trends: {
      unhealthy: to24hBuckets(healthChangedRows),
      incidents: to24hBuckets(incTrend.rows),
      agentsOff: to24hBuckets(agentOffRows),
      failing: to24hBuckets(failTrend.rows),
    },
  };
  return data;
}
