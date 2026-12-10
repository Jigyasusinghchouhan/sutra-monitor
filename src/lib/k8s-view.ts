import { classifyNode, classifyPod, classifyWorkload, clusterHealth, HEALTH_RANK, percent, worst, type ClusterCounts, type K8sHealth } from "../../apps/worker/src/k8s-health";

// Pure assembly of the /kubernetes views from inventory rows (no I/O).

export type NodeRow = { name: string; ready: boolean; conditions: string[]; unschedulable: boolean; kubeletVersion: string | null; cpuAllocatableM: number; cpuRequestedM: number; memAllocatableMb: number; memRequestedMb: number; podsAllocatable: number; podCount: number };
export type WorkloadRow = { kind: string; namespace: string; name: string; desired: number; ready: number; updated: number };
export type PodRow = { namespace: string; name: string; node: string | null; phase: string; ready: boolean; restarts: number; reason: string | null; ownerKind: string | null; ownerName: string | null; startedAt: string | null };

export type NodeView = NodeRow & { health: K8sHealth; healthReason: string | null; cpuPercent: number | null; memPercent: number | null };
export type PodView = PodRow & { health: K8sHealth; healthReason: string | null };
export type WorkloadView = WorkloadRow & { health: K8sHealth; reasons: string[]; podCount: number };
export type NamespaceView = { name: string; phase: string; workloads: number; workloadsUnhealthy: number; pods: number; podsUnhealthy: number; health: K8sHealth };

export type ClusterView = { counts: ClusterCounts; health: K8sHealth; nodes: NodeView[]; namespaces: NamespaceView[]; workloads: WorkloadView[]; attention: WorkloadView[] };

export function buildNodeViews(rows: NodeRow[]): NodeView[] {
  return rows.map((n) => { const c = classifyNode(n); return { ...n, health: c.health, healthReason: c.reason, cpuPercent: percent(n.cpuRequestedM, n.cpuAllocatableM), memPercent: percent(n.memRequestedMb, n.memAllocatableMb) }; })
    .sort((a, b) => HEALTH_RANK[b.health] - HEALTH_RANK[a.health] || a.name.localeCompare(b.name));
}

export function buildPodViews(rows: PodRow[]): PodView[] {
  return rows.map((p) => { const c = classifyPod(p); return { ...p, health: c.health, healthReason: c.reason }; })
    .sort((a, b) => HEALTH_RANK[b.health] - HEALTH_RANK[a.health] || a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
}

export function buildClusterView(nodeRows: NodeRow[], namespaces: Array<{ name: string; phase: string }>, workloadRows: WorkloadRow[], podRows: PodRow[]): ClusterView {
  const nodes = buildNodeViews(nodeRows);
  const pods = buildPodViews(podRows);
  const podsByOwner = new Map<string, PodView[]>();
  const nsPods = new Map<string, { total: number; bad: number }>();
  for (const p of pods) {
    const ns = nsPods.get(p.namespace) ?? { total: 0, bad: 0 };
    ns.total += 1; if (p.health !== "ok") ns.bad += 1;
    nsPods.set(p.namespace, ns);
    if (p.ownerKind && p.ownerName) {
      const k = `${p.ownerKind}|${p.namespace}|${p.ownerName}`;
      const list = podsByOwner.get(k) ?? []; list.push(p); podsByOwner.set(k, list);
    }
  }
  const workloads: WorkloadView[] = workloadRows.map((w) => {
    const owned = podsByOwner.get(`${w.kind}|${w.namespace}|${w.name}`) ?? [];
    const c = classifyWorkload(w, owned.map((p) => ({ health: p.health, reason: p.healthReason })));
    return { ...w, health: c.health, reasons: c.reasons, podCount: owned.length };
  }).sort((a, b) => HEALTH_RANK[b.health] - HEALTH_RANK[a.health] || a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));

  const nsViews = new Map<string, NamespaceView>();
  const nsOf = (name: string, phase = "Active") => { let v = nsViews.get(name); if (!v) { v = { name, phase, workloads: 0, workloadsUnhealthy: 0, pods: 0, podsUnhealthy: 0, health: "ok" }; nsViews.set(name, v); } return v; };
  for (const n of namespaces) nsOf(n.name, n.phase);
  for (const w of workloads) { const v = nsOf(w.namespace); v.workloads += 1; if (w.health !== "ok") { v.workloadsUnhealthy += 1; v.health = worst(v.health, w.health); } }
  for (const [name, c] of nsPods) { const v = nsOf(name); v.pods = c.total; v.podsUnhealthy = c.bad; if (c.bad > 0) v.health = worst(v.health, "warning"); }

  const counts: ClusterCounts = {
    nodes: nodes.length, nodesNotReady: nodes.filter((n) => !n.ready).length,
    workloads: workloads.length, workloadsUnhealthy: workloads.filter((w) => w.health !== "ok").length,
    pods: pods.length, podsUnhealthy: pods.filter((p) => p.health !== "ok").length,
  };
  let health = clusterHealth(counts);
  for (const n of nodes) health = worst(health, n.health === "critical" ? "critical" : "ok");
  return {
    counts, health, nodes, workloads,
    namespaces: [...nsViews.values()].sort((a, b) => HEALTH_RANK[b.health] - HEALTH_RANK[a.health] || a.name.localeCompare(b.name)),
    attention: workloads.filter((w) => w.health !== "ok"),
  };
}
