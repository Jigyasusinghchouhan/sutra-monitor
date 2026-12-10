import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashSecret } from "@/lib/agent-crypto";
import { bearerCredential } from "@/lib/agent-auth";
import { rateLimit } from "@/lib/rate-limit";
import { K8S_LIMITS, parseSnapshot } from "@/lib/k8s-ingest";
import { replaceSnapshot } from "@/lib/k8s-store";

export const runtime = "nodejs";

/** Kubernetes collector snapshot. Authenticated by the cluster's bearer token (SHA-256 stored, revocable). The snapshot is validated
 * and capped, then replaces the cluster's inventory atomically. A failed ingest is recorded on the cluster (last_error) and returned. */
export async function POST(request: NextRequest) {
  const token = bearerCredential(request);
  if (!token) return NextResponse.json({ error: "A bearer token is required." }, { status: 401 });
  const found = await db.query(`SELECT id FROM k8s_clusters WHERE token_hash = $1 AND revoked_at IS NULL`, [hashSecret(token)]);
  const clusterId = found.rows[0]?.id as string | undefined;
  if (!clusterId) return NextResponse.json({ error: "Token is invalid or revoked." }, { status: 401 });

  const limit = rateLimit(`k8s-ingest:${clusterId}`, K8S_LIMITS.ingestsPerMinute, 60_000);
  if (!limit.ok) return NextResponse.json({ error: "Too many snapshots; slow down." }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } });

  if (Number(request.headers.get("content-length") ?? 0) > K8S_LIMITS.maxBodyBytes) return NextResponse.json({ error: "Snapshot too large." }, { status: 413 });
  const text = await request.text();
  if (text.length > K8S_LIMITS.maxBodyBytes) return NextResponse.json({ error: "Snapshot too large." }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return NextResponse.json({ error: "Body is not valid JSON." }, { status: 400 }); }
  const snapshot = parseSnapshot(body);
  if ("fatal" in snapshot) return NextResponse.json({ error: snapshot.fatal }, { status: 400 });

  const client = await db.connect();
  try {
    await replaceSnapshot(client, clusterId, snapshot);
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "unknown error";
    await db.query(`UPDATE k8s_clusters SET last_error = $2 WHERE id = $1`, [clusterId, message]).catch(() => undefined);
    console.error(JSON.stringify({ event: "k8s_ingest_error", clusterId, error: message }));
    return NextResponse.json({ error: "Could not store the snapshot." }, { status: 500 });
  } finally { client.release(); }
  return NextResponse.json({ accepted: { nodes: snapshot.nodes.length, workloads: snapshot.workloads.length, pods: snapshot.pods.length }, dropped: snapshot.dropped });
}
