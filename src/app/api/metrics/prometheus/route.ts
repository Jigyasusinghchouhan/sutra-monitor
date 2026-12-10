import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { fail } from "@/lib/api-response";
import { authenticateMetricToken } from "@/lib/custom-metrics-store";
import { renderPrometheus, type PromCustom } from "@/lib/custom-metrics";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const OFFLINE_SEC = Number(process.env.MONITOR_AGENT_OFFLINE_TIMEOUT_MS ?? 90_000) / 1000;

/** Prometheus exposition: fleet health plus the latest value of each custom series. Bearer token with scope "scrape". */
export async function GET(request: NextRequest) {
  const ipLimit = rateLimit(`metrics-prom-ip:${clientIp(request)}`, 120, 60_000);
  if (!ipLimit.ok) return fail("Too many requests.", 429, { retryAfterSec: ipLimit.retryAfterSec });
  const token = await authenticateMetricToken(request.headers.get("authorization"), "scrape");
  if (!token) return fail("A valid scrape bearer token is required.", 401);
  const [servers, incidents, series] = await Promise.all([
    db.query(`SELECT id, display_name AS name, environment, EXTRACT(EPOCH FROM (now() - last_heartbeat))::int AS age FROM servers WHERE revoked_at IS NULL AND status <> 'pending' ORDER BY display_name`),
    db.query(`SELECT severity, count(*)::int AS count FROM incidents WHERE status IN ('open', 'acknowledged') GROUP BY severity`),
    db.query(`SELECT name, tags, source, last_value AS value, last_at FROM custom_metric_series WHERE last_at IS NOT NULL AND last_at > now() - interval '1 day' ORDER BY name, id LIMIT 20000`),
  ]);
  const custom: PromCustom = series.rows.map((r) => ({ name: r.name as string, tags: r.tags as Record<string, string>, value: Number(r.value), atMs: new Date(r.last_at as string).getTime(), source: r.source as string }));
  const body = renderPrometheus({
    servers: servers.rows.map((r) => ({ id: r.id as string, name: r.name as string, environment: (r.environment as string | null) ?? null, up: r.age !== null && Number(r.age) <= OFFLINE_SEC, heartbeatAgeSec: r.age === null ? null : Number(r.age) })),
    openIncidents: incidents.rows.map((r) => ({ severity: r.severity as string, count: Number(r.count) })),
  }, custom);
  return new NextResponse(body, { headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" } });
}
