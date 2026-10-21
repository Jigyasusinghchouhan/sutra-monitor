import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

// Intentionally unauthenticated (public status page). Hardened because anyone can hit it:
//  - per-IP rate limit, 429 + Retry-After
//  - response cached in-process for CACHE_MS with single-flight, so DB load is O(1) regardless of traffic
//  - queries touch only the public checks, bounded to 30 days
//  - never exposes hostnames, server names, or internal IDs beyond the check's display name
const CACHE_MS = 30_000;
const PER_IP_LIMIT = 60; // per minute

type Payload = { overall: string; checks: unknown[]; generatedAt: string };
let cache: { at: number; payload: Payload } | null = null;
let inflight: Promise<Payload> | null = null;

async function build(): Promise<Payload> {
  const result = await db.query(`
    WITH pub AS (SELECT id, name FROM checks WHERE archived_at IS NULL AND enabled = true AND is_public = true),
    latest AS (
      SELECT p.id, (SELECT status FROM check_results r WHERE r.check_id = p.id ORDER BY received_at DESC LIMIT 1) AS status
      FROM pub p
    ),
    up AS (
      SELECT h.check_id, sum(h.ok_count)::float8 / NULLIF(sum(h.ok_count + h.fail_count + h.unknown_count), 0)::float8 * 100 AS pct
      FROM check_result_hourly h JOIN pub p ON p.id = h.check_id
      WHERE h.bucket > now() - interval '30 days'
      GROUP BY h.check_id
    )
    SELECT pub.name, latest.status AS "latestStatus", up.pct AS "uptimePct"
    FROM pub JOIN latest ON latest.id = pub.id LEFT JOIN up ON up.check_id = pub.id
    ORDER BY pub.name ASC
  `);
  const checks = (result.rows as Array<{ name: string; latestStatus: string | null; uptimePct: number | null }>).map((c, index) => ({
    id: String(index), // opaque ordinal: internal check IDs are not exposed
    name: c.name,
    status: c.latestStatus === "ok" ? "operational" : c.latestStatus === "fail" ? "down" : "unknown",
    uptimePct30d: c.uptimePct,
  }));
  const overall = checks.some((c) => c.status === "down") ? "down" : checks.some((c) => c.status === "unknown") ? "unknown" : "operational";
  return { overall, checks, generatedAt: new Date().toISOString() };
}

export async function GET(request: Request) {
  const limited = rateLimit(`status:${clientIp(request)}`, PER_IP_LIMIT, 60_000);
  if (!limited.ok) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } });
  }

  const headers = { "Cache-Control": "public, max-age=15, stale-while-revalidate=30" };
  if (cache && Date.now() - cache.at < CACHE_MS) return NextResponse.json(cache.payload, { headers });

  try {
    inflight ??= build().finally(() => { inflight = null; });
    const payload = await inflight;
    cache = { at: Date.now(), payload };
    return NextResponse.json(payload, { headers });
  } catch (error) {
    console.error("status endpoint query failed", error instanceof Error ? error.message : error);
    // Serve stale data (clearly dated by generatedAt) rather than an error page, if we have any.
    if (cache) return NextResponse.json(cache.payload, { headers: { ...headers, "X-Status-Stale": "1" } });
    return NextResponse.json({ error: "Status temporarily unavailable." }, { status: 503 });
  }
}
