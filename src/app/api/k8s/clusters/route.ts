import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { classifyPod, clusterHealth, type ClusterCounts } from "../../../../../apps/worker/src/k8s-health";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const clusters = (await db.query(
    `SELECT c.id, c.name, c.created_at AS "createdAt", c.last_seen_at AS "lastSeenAt", c.collector_version AS "collectorVersion", c.kubernetes_version AS "kubernetesVersion", c.last_error AS "lastError",
            (SELECT count(*)::int FROM k8s_nodes n WHERE n.cluster_id = c.id) AS nodes,
            (SELECT count(*)::int FROM k8s_nodes n WHERE n.cluster_id = c.id AND NOT n.ready) AS "nodesNotReady",
            (SELECT count(*)::int FROM k8s_workloads w WHERE w.cluster_id = c.id) AS workloads,
            (SELECT count(*)::int FROM k8s_workloads w WHERE w.cluster_id = c.id AND w.desired > 0 AND w.ready < w.desired) AS "workloadsUnhealthy",
            (SELECT count(*)::int FROM k8s_namespaces s WHERE s.cluster_id = c.id) AS namespaces
       FROM k8s_clusters c WHERE c.revoked_at IS NULL ORDER BY c.name`)).rows as Array<Record<string, unknown> & { id: string; lastSeenAt: string | null; nodes: number; nodesNotReady: number; workloads: number; workloadsUnhealthy: number }>;
  // Pod health is classified in TypeScript (one rule set); the DB only groups identical pod states.
  const groups = (await db.query(
    `SELECT cluster_id AS "clusterId", phase, ready, reason, (restarts >= 5) AS many, count(*)::int AS n FROM k8s_pods GROUP BY 1, 2, 3, 4, 5`)).rows as Array<{ clusterId: string; phase: string; ready: boolean; reason: string | null; many: boolean; n: number }>;
  const pods = new Map<string, { total: number; bad: number }>();
  for (const g of groups) {
    const e = pods.get(g.clusterId) ?? { total: 0, bad: 0 };
    e.total += g.n;
    if (classifyPod({ phase: g.phase, ready: g.ready, reason: g.reason, restarts: g.many ? 5 : 0 }).health !== "ok") e.bad += g.n;
    pods.set(g.clusterId, e);
  }
  return NextResponse.json({
    clusters: clusters.map((c) => {
      const p = pods.get(c.id) ?? { total: 0, bad: 0 };
      const counts: ClusterCounts = { nodes: c.nodes, nodesNotReady: c.nodesNotReady, workloads: c.workloads, workloadsUnhealthy: c.workloadsUnhealthy, pods: p.total, podsUnhealthy: p.bad };
      const stale = !c.lastSeenAt || Date.now() - new Date(c.lastSeenAt).getTime() > 5 * 60_000;
      return { ...c, pods: p.total, podsUnhealthy: p.bad, stale, health: stale ? "unknown" : clusterHealth(counts) };
    }),
  });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("servers:write"); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 80 || /[\u0000-\u001f]/.test(name)) return NextResponse.json({ error: "Cluster name must be 1-80 characters." }, { status: 400 });
  const token = `k8s_${createSecret()}`;
  try {
    const row = await db.query(`INSERT INTO k8s_clusters (name, token_hash, created_by) VALUES ($1, $2, $3) RETURNING id`, [name, hashSecret(token), authz.admin.id]);
    const id = row.rows[0].id as string;
    await logAudit({ actorId: authz.admin.id, action: "k8s_cluster.create", targetType: "k8s_cluster", targetId: id, detail: { name } });
    // The token is shown exactly once; only its hash is stored.
    return NextResponse.json({ id, name, token }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return NextResponse.json({ error: "A cluster with that name already exists." }, { status: 409 });
    throw error;
  }
}
