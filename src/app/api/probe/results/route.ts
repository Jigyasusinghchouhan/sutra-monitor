import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { resolveProbeLocationId } from "@/lib/probe-auth";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = new Set(["ok", "fail", "unknown"]);
const MAX_DETAIL_BYTES = 8_192;

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const items = Array.isArray(body?.results) ? body.results as Array<Record<string, unknown>> : [];
  if (items.length === 0 || items.length > 200) return NextResponse.json({ error: "1-200 results are required." }, { status: 400 });
  const locationId = await resolveProbeLocationId(request, request.headers.get("x-probe-version"));
  if (!locationId) return NextResponse.json({ error: "Credential is invalid or revoked." }, { status: 401 });

  const rows: Array<{ checkId: string; status: string; latencyMs: number | null; detail: string; key: string }> = [];
  let rejected = 0;
  const seen = new Set<string>();
  for (const item of items) {
    const checkId = typeof item.checkId === "string" ? item.checkId : "";
    const status = typeof item.status === "string" ? item.status : "";
    const key = typeof item.idempotencyKey === "string" ? item.idempotencyKey.slice(0, 120) : "";
    const detail = JSON.stringify(item.detail && typeof item.detail === "object" ? item.detail : {});
    if (!UUID_RE.test(checkId) || !STATUSES.has(status) || !key || detail.length > MAX_DETAIL_BYTES) { rejected += 1; continue; }
    if (seen.has(`${checkId}|${key}`)) continue;
    seen.add(`${checkId}|${key}`);
    const latencyMs = Number.isInteger(item.latencyMs) && Number(item.latencyMs) >= 0 && Number(item.latencyMs) < 2_147_483_647 ? Number(item.latencyMs) : null;
    rows.push({ checkId, status, latencyMs, detail, key });
  }
  // Only results for checks actually assigned to this location are stored.
  const inserted = rows.length === 0 ? { rows: [] as Array<{ checkId: string }> } : await db.query(
    `INSERT INTO probe_results (check_id, location_id, status, latency_ms, detail, idempotency_key)
     SELECT i.check_id, $1, i.status, i.latency_ms, i.detail::jsonb, i.key
       FROM unnest($2::uuid[], $3::text[], $4::int[], $5::text[], $6::text[]) AS i(check_id, status, latency_ms, detail, key)
       JOIN check_probe_locations cpl ON cpl.check_id = i.check_id AND cpl.location_id = $1
     ON CONFLICT DO NOTHING
     RETURNING check_id AS "checkId"`,
    [locationId, rows.map((r) => r.checkId), rows.map((r) => r.status), rows.map((r) => r.latencyMs), rows.map((r) => r.detail), rows.map((r) => r.key)],
  );
  return NextResponse.json({ accepted: inserted.rows.length, rejected, receivedAt: new Date().toISOString() });
}
