import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { bearerCredential, resolveAgentServerId } from "@/lib/agent-auth";

export const runtime = "nodejs";

const validStatuses = new Set(["ok", "fail", "unknown"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DETAIL_BYTES = 16_384;

type AgentResult = {
  checkId?: unknown;
  status?: unknown;
  latencyMs?: unknown;
  detail?: unknown;
  idempotencyKey?: unknown;
  agentTimestamp?: unknown;
};

export async function POST(request: NextRequest) {
  const credential = bearerCredential(request);
  const body = await request.json().catch(() => null);
  const sequence = Number.isSafeInteger(body?.sequence) ? Number(body.sequence) : null;
  const results = Array.isArray(body?.results) ? body.results as AgentResult[] : [];

  if (!credential || sequence === null || sequence < 1 || results.length === 0 || results.length > 500) {
    return NextResponse.json({ error: "A bearer credential, positive sequence, and 1-500 results are required." }, { status: 400 });
  }

  const serverId = await resolveAgentServerId(request);
  if (!serverId) return NextResponse.json({ error: "Credential is invalid or revoked." }, { status: 401 });


  // Validate every item up front. A malformed item is dropped (and reported back) instead of failing
  // the whole batch, which would make the agent retry the same poisoned batch forever.
  const rows: Array<{ checkId: string; status: string; latencyMs: number | null; detail: string; agentTs: string | null; key: string }> = [];
  const rejected: string[] = [];
  const seenKeys = new Set<string>();
  for (const item of results) {
    const checkId = typeof item.checkId === "string" ? item.checkId : "";
    const status = typeof item.status === "string" ? item.status : "";
    if (!UUID_RE.test(checkId) || !validStatuses.has(status)) { rejected.push(checkId.slice(0, 40)); continue; }
    // Keys are scoped by check (and checks are verified to belong to this server below), so one agent
    // can never suppress another server's results by choosing a colliding key.
    const key = (typeof item.idempotencyKey === "string" && item.idempotencyKey ? item.idempotencyKey : `${sequence}`).slice(0, 180);
    const dedupeId = `${checkId}|${key}`;
    if (seenKeys.has(dedupeId)) continue;
    seenKeys.add(dedupeId);
    let detail = JSON.stringify(item.detail ?? {});
    if (detail.length > MAX_DETAIL_BYTES && item.detail && typeof item.detail === "object") {
      // Oversized failure context must never make the RESULT disappear: drop the bulky log excerpt, keep the status.
      const { recentLogs: _dropped, ...rest } = item.detail as Record<string, unknown>;
      detail = JSON.stringify({ ...rest, logsTruncated: true });
    }
    if (detail.length > MAX_DETAIL_BYTES) { rejected.push(checkId); continue; }
    const latencyMs = Number.isInteger(item.latencyMs) && Number(item.latencyMs) >= 0 && Number(item.latencyMs) < 2_147_483_647 ? Number(item.latencyMs) : null;
    let agentTs: string | null = null;
    if (typeof item.agentTimestamp === "string") { const t = Date.parse(item.agentTimestamp); if (Number.isFinite(t)) agentTs = new Date(t).toISOString(); }
    rows.push({ checkId, status, latencyMs, detail, agentTs, key });
  }

  // A service that a timer (or another unit) starts is "static" in systemd and sits `inactive` between runs. The agent reports that as
  // a failed check, which is a false alert: treat it as idle. A real failure ("failed" state, crash loop) is untouched.
  const maybeIdle = rows.filter((r) => r.status === "fail" && r.detail.includes('"state":"inactive"'));
  if (maybeIdle.length > 0) {
    const idle = new Set(((await db.query(
      `SELECT c.id FROM checks c JOIN server_systemd_units u ON u.server_id = c.server_id AND u.unit_type = 'service' AND u.name = (c.config->>'unit')
        WHERE c.id = ANY($1::uuid[]) AND c.server_id = $2 AND c.check_type = 'systemd_service' AND u.enabled_state = 'static' AND u.active_state = 'inactive'`,
      [maybeIdle.map((r) => r.checkId), serverId])).rows as Array<{ id: string }>).map((r) => r.id));
    for (const r of maybeIdle) {
      if (!idle.has(r.checkId)) continue;
      let d: Record<string, unknown> = {};
      try { d = JSON.parse(r.detail) as Record<string, unknown>; } catch { /* keep empty */ }
      delete d.recentLogs;
      r.status = "ok"; r.detail = JSON.stringify({ ...d, idle: true, note: "Static unit: idle between timer runs" });
    }
  }

  // One atomic statement: ownership check -> claim (check, key) in check_result_keys -> insert the result.
  // Retries, restarts and concurrent duplicate requests all converge on exactly one stored row. The result is
  // timestamped with the agent's own observation time when it is plausible (within the last hour, never in the
  // future), so late/out-of-order deliveries sort correctly and land in the right partition.
  const inserted = rows.length === 0 ? { rows: [] as Array<{ checkId: string }> } : await db.query(
    `WITH input AS (
       SELECT * FROM unnest($1::uuid[], $2::text[], $3::int[], $4::text[], $5::timestamptz[], $6::text[]) AS t(check_id, status, latency_ms, detail, agent_ts, key)
     ), owned AS (
       SELECT i.* FROM input i JOIN checks c ON c.id = i.check_id AND c.server_id = $7 AND c.archived_at IS NULL
     ), fresh AS (
       INSERT INTO check_result_keys (check_id, idempotency_key) SELECT check_id, key FROM owned ON CONFLICT DO NOTHING RETURNING check_id, idempotency_key
     )
     INSERT INTO check_results (check_id, status, latency_ms, detail, agent_sequence, agent_timestamp, source, idempotency_key, received_at)
     SELECT o.check_id, o.status, o.latency_ms, o.detail::jsonb, $8, o.agent_ts, 'agent', o.key,
            CASE WHEN o.agent_ts IS NOT NULL AND o.agent_ts > now() - interval '1 hour' THEN LEAST(o.agent_ts, now()) ELSE now() END
     FROM owned o JOIN fresh f ON f.check_id = o.check_id AND f.idempotency_key = o.key
     RETURNING check_id AS "checkId"`,
    [rows.map((r) => r.checkId), rows.map((r) => r.status), rows.map((r) => r.latencyMs), rows.map((r) => r.detail), rows.map((r) => r.agentTs), rows.map((r) => r.key), serverId, sequence],
  );

  const accepted = (inserted.rows as Array<{ checkId: string }>).map((r) => r.checkId);
  const acceptedSet = new Set(accepted);
  const skipped = rows.map((r) => r.checkId).filter((id) => !acceptedSet.has(id));
  return NextResponse.json({ accepted, skipped, rejected: rejected.length, receivedAt: new Date().toISOString() });
}
