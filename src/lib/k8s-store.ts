import type { PoolClient } from "pg";
import type { Snapshot } from "@/lib/k8s-ingest";

/** Replaces a cluster's whole inventory with the collector's snapshot, atomically (readers never see a half-written cluster). */
export async function replaceSnapshot(client: PoolClient, clusterId: string, s: Snapshot): Promise<void> {
  await client.query("BEGIN");
  try {
    for (const t of ["k8s_nodes", "k8s_namespaces", "k8s_workloads", "k8s_pods", "k8s_events"]) await client.query(`DELETE FROM ${t} WHERE cluster_id = $1`, [clusterId]);
    if (s.nodes.length) await client.query(
      `INSERT INTO k8s_nodes (cluster_id, name, ready, conditions, unschedulable, kubelet_version, cpu_allocatable_m, cpu_requested_m, mem_allocatable_mb, mem_requested_mb, pods_allocatable, pod_count)
       SELECT $1, x.name, x.ready, ARRAY(SELECT jsonb_array_elements_text(x.conditions)), x.unschedulable, x."kubeletVersion", x."cpuAllocatableM", x."cpuRequestedM", x."memAllocatableMb", x."memRequestedMb", x."podsAllocatable", x."podCount"
       FROM jsonb_to_recordset($2::jsonb) AS x(name text, ready boolean, conditions jsonb, unschedulable boolean, "kubeletVersion" text, "cpuAllocatableM" bigint, "cpuRequestedM" bigint, "memAllocatableMb" bigint, "memRequestedMb" bigint, "podsAllocatable" int, "podCount" int)`,
      [clusterId, JSON.stringify(s.nodes)]);
    if (s.namespaces.length) await client.query(
      `INSERT INTO k8s_namespaces (cluster_id, name, phase) SELECT $1, x.name, x.phase FROM jsonb_to_recordset($2::jsonb) AS x(name text, phase text)`, [clusterId, JSON.stringify(s.namespaces)]);
    if (s.workloads.length) await client.query(
      `INSERT INTO k8s_workloads (cluster_id, kind, namespace, name, desired, ready, updated) SELECT $1, x.kind, x.namespace, x.name, x.desired, x.ready, x.updated
       FROM jsonb_to_recordset($2::jsonb) AS x(kind text, namespace text, name text, desired int, ready int, updated int)`, [clusterId, JSON.stringify(s.workloads)]);
    if (s.pods.length) await client.query(
      `INSERT INTO k8s_pods (cluster_id, namespace, name, node, phase, ready, restarts, reason, owner_kind, owner_name, started_at)
       SELECT $1, x.namespace, x.name, x.node, x.phase, x.ready, x.restarts, x.reason, x."ownerKind", x."ownerName", x."startedAt"
       FROM jsonb_to_recordset($2::jsonb) AS x(namespace text, name text, node text, phase text, ready boolean, restarts int, reason text, "ownerKind" text, "ownerName" text, "startedAt" timestamptz)`,
      [clusterId, JSON.stringify(s.pods)]);
    if (s.events.length) await client.query(
      `INSERT INTO k8s_events (cluster_id, namespace, involved_kind, involved_name, reason, message, count, last_seen)
       SELECT $1, x.namespace, x."involvedKind", x."involvedName", x.reason, x.message, x.count, x."lastSeen"
       FROM jsonb_to_recordset($2::jsonb) AS x(namespace text, "involvedKind" text, "involvedName" text, reason text, message text, count int, "lastSeen" timestamptz)`,
      [clusterId, JSON.stringify(s.events)]);
    await client.query(`UPDATE k8s_clusters SET last_seen_at = now(), collector_version = $2, kubernetes_version = $3, last_error = NULL WHERE id = $1`, [clusterId, s.collectorVersion, s.kubernetesVersion]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
