import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { resolveAgentServerId } from "@/lib/agent-auth";
import { rateLimit } from "@/lib/rate-limit";
import { LOG_LIMITS, parseIngestBatch } from "@/lib/logs";

export const runtime = "nodejs";

/** Batch log ingest. Authenticated with the agent's bearer credential (same as /api/agent/*). Lines are validated,
 * truncated and secret-redacted BEFORE storage; a bad line is dropped and counted rather than failing the batch. */
export async function POST(request: NextRequest) {
  const serverId = await resolveAgentServerId(request);
  if (!serverId) return NextResponse.json({ error: "Credential is invalid or revoked." }, { status: 401 });

  const limit = rateLimit(`logs-ingest:${serverId}`, LOG_LIMITS.batchesPerMinute, 60_000);
  if (!limit.ok) return NextResponse.json({ error: "Too many log batches; slow down." }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } });

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > LOG_LIMITS.maxBodyBytes) return NextResponse.json({ error: "Batch too large." }, { status: 413 });
  const text = await request.text();
  if (text.length > LOG_LIMITS.maxBodyBytes) return NextResponse.json({ error: "Batch too large." }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return NextResponse.json({ error: "Body is not valid JSON." }, { status: 400 }); }

  const server = await db.query(`SELECT COALESCE(NULLIF(display_name, ''), hostname) AS name FROM servers WHERE id = $1`, [serverId]);
  const parsed = parseIngestBatch(body, { defaultHost: String(server.rows[0]?.name ?? "") });
  if ("fatal" in parsed) return NextResponse.json({ error: parsed.fatal }, { status: 400 });

  const e = parsed.entries;
  if (e.length > 0) {
    await db.query(
      `INSERT INTO log_entries (ts, server_id, host, service, level, message, tags)
       SELECT * FROM unnest($1::timestamptz[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[])`,
      [e.map((x) => x.ts), e.map(() => serverId), e.map((x) => x.host), e.map((x) => x.service), e.map((x) => x.level), e.map((x) => x.message), e.map((x) => JSON.stringify(x.tags))],
    );
  }
  return NextResponse.json({ accepted: e.length, rejected: parsed.rejected, errors: parsed.errors });
}
