// Kubernetes health classification (no I/O, no imports): shared by the worker (auto-checks) and the web API/UI (health summary).

export type K8sHealth = "ok" | "warning" | "critical";
export const HEALTH_RANK: Record<K8sHealth, number> = { ok: 0, warning: 1, critical: 2 };
export const worst = (a: K8sHealth, b: K8sHealth): K8sHealth => (HEALTH_RANK[a] >= HEALTH_RANK[b] ? a : b);

/** Container waiting/terminated reasons that mean the pod will not recover without a human. */
export const CRITICAL_POD_REASONS = new Set([
  "CrashLoopBackOff", "OOMKilled", "ImagePullBackOff", "ErrImagePull", "InvalidImageName", "ErrImageNeverPull",
  "CreateContainerConfigError", "CreateContainerError", "RunContainerError", "Error", "ContainerCannotRun", "DeadlineExceeded", "Evicted",
]);
const WARNING_POD_REASONS = new Set(["Unschedulable", "ContainerCreating", "PodInitializing", "NodeLost"]);
export const RESTART_WARNING = 5;

export type PodFacts = { phase: string; ready: boolean; restarts: number; reason: string | null };
export type PodHealth = { health: K8sHealth; reason: string | null };

export function classifyPod(p: PodFacts): PodHealth {
  if (p.phase === "Succeeded") return { health: "ok", reason: null };
  if (p.reason && CRITICAL_POD_REASONS.has(p.reason)) return { health: "critical", reason: p.reason };
  if (p.phase === "Failed") return { health: "critical", reason: p.reason ?? "Failed" };
  if (p.phase === "Unknown") return { health: "warning", reason: p.reason ?? "Unknown" };
  if (p.reason && WARNING_POD_REASONS.has(p.reason) && p.phase === "Pending") return { health: "warning", reason: p.reason };
  if (p.phase === "Running" && !p.ready) return { health: "warning", reason: p.reason ?? "NotReady" };
  if (p.restarts >= RESTART_WARNING && p.reason) return { health: "warning", reason: `${p.reason} (${p.restarts} restarts)` };
  return { health: "ok", reason: null };
}

export type WorkloadFacts = { kind: string; desired: number; ready: number };
export type WorkloadHealth = { health: K8sHealth; reasons: string[] };

/** `pods` are the workload's pods (already classified). Scaled-to-zero workloads are healthy by definition. */
export function classifyWorkload(w: WorkloadFacts, pods: PodHealth[]): WorkloadHealth {
  const reasons = [...new Set(pods.filter((p) => p.health !== "ok" && p.reason).map((p) => p.reason as string))].sort();
  if (w.desired <= 0) return { health: "ok", reasons: [] };
  const anyCritical = pods.some((p) => p.health === "critical");
  if (w.ready <= 0) return { health: "critical", reasons: reasons.length ? reasons : ["NoReadyReplicas"] };
  if (w.ready < w.desired) return { health: anyCritical ? "critical" : "warning", reasons: reasons.length ? reasons : [`${w.ready}/${w.desired} ready`] };
  return { health: "ok", reasons: [] };
}

export type NodeFacts = { ready: boolean; conditions: string[] };
export function classifyNode(n: NodeFacts): { health: K8sHealth; reason: string | null } {
  if (!n.ready) return { health: "critical", reason: "NotReady" };
  if (n.conditions.length > 0) return { health: "warning", reason: n.conditions.join(", ") };
  return { health: "ok", reason: null };
}

export const percent = (used: number, total: number): number | null => (total > 0 ? Math.round((used / total) * 1000) / 10 : null);

export type ClusterCounts = { nodes: number; nodesNotReady: number; workloads: number; workloadsUnhealthy: number; pods: number; podsUnhealthy: number };
export function clusterHealth(c: ClusterCounts): K8sHealth {
  if (c.nodesNotReady > 0 || c.workloadsUnhealthy > 0) return c.nodesNotReady > 0 ? "critical" : "warning";
  return c.podsUnhealthy > 0 ? "warning" : "ok";
}

/** Checks are only created/failed once an object has been unhealthy for `graceMs` continuously (rollouts are transient). */
export function pastGrace(firstUnhealthyMs: number | undefined, nowMs: number, graceMs: number): boolean {
  return firstUnhealthyMs !== undefined && nowMs - firstUnhealthyMs >= graceMs;
}
