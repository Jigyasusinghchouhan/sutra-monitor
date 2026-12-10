import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { buildClusterView, buildPodViews, type NodeRow, type PodRow, type WorkloadRow } from "@/lib/k8s-view";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Ctx = { params: Promise<{ id: string }> };

/** Cluster drill-down. Always: health, nodes, namespaces, workloads needing attention, recent warning events.
 * ?namespace=ns adds that namespace's workloads and pods; ?namespace=ns&workload=Kind/name narrows the pods to one workload. */
export async function GET(request: NextRequest, { params }: Ctx) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const cluster = (await db.query(
    `SELECT id, name, created_at AS "createdAt", last_seen_at AS "lastSeenAt", collector_version AS "collectorVersion", kubernetes_version AS "kubernetesVersion", last_error AS "lastError"
       FROM k8s_clusters WHERE id = $1 AND revoked_at IS NULL`, [id])).rows[0];
  if (!cluster) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const namespace = request.nextUrl.searchParams.get("namespace");
  const workload = request.nextUrl.searchParams.get("workload");

  const [nodes, namespaces, workloads, pods, events] = await Promise.all([
    db.query(`SELECT name, ready, conditions, unschedulable, kubelet_version AS "kubeletVersion", cpu_allocatable_m::int AS "cpuAllocatableM", cpu_requested_m::int AS "cpuRequestedM", mem_allocatable_mb::int AS "memAllocatableMb", mem_requested_mb::int AS "memRequestedMb", pods_allocatable AS "podsAllocatable", pod_count AS "podCount" FROM k8s_nodes WHERE cluster_id = $1`, [id]),
    db.query(`SELECT name, phase FROM k8s_namespaces WHERE cluster_id = $1`, [id]),
    db.query(`SELECT kind, namespace, name, desired, ready, updated FROM k8s_workloads WHERE cluster_id = $1`, [id]),
    db.query(`SELECT namespace, name, node, phase, ready, restarts, reason, owner_kind AS "ownerKind", owner_name AS "ownerName", started_at AS "startedAt" FROM k8s_pods WHERE cluster_id = $1`, [id]),
    db.query(`SELECT namespace, involved_kind AS "involvedKind", involved_name AS "involvedName", reason, message, count, last_seen AS "lastSeen" FROM k8s_events WHERE cluster_id = $1 AND ($2::text IS NULL OR namespace = $2) ORDER BY last_seen DESC LIMIT 50`, [id, namespace]),
  ]);
  const view = buildClusterView(nodes.rows as NodeRow[], namespaces.rows as Array<{ name: string; phase: string }>, workloads.rows as WorkloadRow[], pods.rows as PodRow[]);
  let podList: ReturnType<typeof buildPodViews> | undefined;
  if (namespace) {
    const [kind, name] = (workload ?? "").split("/");
    podList = buildPodViews((pods.rows as PodRow[]).filter((p) => p.namespace === namespace && (!workload || (p.ownerKind === kind && p.ownerName === name))));
  }
  return NextResponse.json({
    cluster, counts: view.counts, health: view.health, nodes: view.nodes, namespaces: view.namespaces, attention: view.attention.slice(0, 100), events: events.rows,
    ...(namespace ? { workloads: view.workloads.filter((w) => w.namespace === namespace), pods: podList } : {}),
  });
}

/** Revokes the cluster (its collector is cut off at once and the inventory is deleted). */
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const authz = await authorize("servers:write"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const row = await db.query(`DELETE FROM k8s_clusters WHERE id = $1 RETURNING name`, [id]);
  if (!row.rows[0]) return NextResponse.json({ error: "Not found." }, { status: 404 });
  await logAudit({ actorId: authz.admin.id, action: "k8s_cluster.delete", targetType: "k8s_cluster", targetId: id, detail: { name: row.rows[0].name } });
  return NextResponse.json({ ok: true });
}

/** Rotates the collector token: the old token stops working immediately; the new one is shown once. */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const authz = await authorize("servers:write"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const token = `k8s_${createSecret()}`;
  const row = await db.query(`UPDATE k8s_clusters SET token_hash = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING name`, [id, hashSecret(token)]);
  if (!row.rows[0]) return NextResponse.json({ error: "Not found." }, { status: 404 });
  await logAudit({ actorId: authz.admin.id, action: "k8s_cluster.rotate_token", targetType: "k8s_cluster", targetId: id, detail: { name: row.rows[0].name } });
  return NextResponse.json({ token });
}
