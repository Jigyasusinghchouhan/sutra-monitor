// Validation/normalisation of the Kubernetes collector's snapshot (no I/O). Everything from the collector is untrusted:
// strings are length-capped, numbers clamped, collections capped, malformed items dropped and counted.

export const K8S_LIMITS = { maxBodyBytes: 20_000_000, nodes: 2000, namespaces: 5000, workloads: 20000, pods: 30000, events: 200, ingestsPerMinute: 12 };
export const WORKLOAD_KINDS = ["Deployment", "StatefulSet", "DaemonSet"] as const;

export type NodeIn = { name: string; ready: boolean; conditions: string[]; unschedulable: boolean; kubeletVersion: string | null; cpuAllocatableM: number; cpuRequestedM: number; memAllocatableMb: number; memRequestedMb: number; podsAllocatable: number; podCount: number };
export type NamespaceIn = { name: string; phase: string };
export type WorkloadIn = { kind: string; namespace: string; name: string; desired: number; ready: number; updated: number };
export type PodIn = { namespace: string; name: string; node: string | null; phase: string; ready: boolean; restarts: number; reason: string | null; ownerKind: string | null; ownerName: string | null; startedAt: string | null };
export type EventIn = { namespace: string; involvedKind: string | null; involvedName: string | null; reason: string; message: string; count: number; lastSeen: string };
export type Snapshot = { collectorVersion: string | null; kubernetesVersion: string | null; nodes: NodeIn[]; namespaces: NamespaceIn[]; workloads: WorkloadIn[]; pods: PodIn[]; events: EventIn[]; dropped: number };

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-]{0,252}$/; // DNS-1123-ish plus the odd colon; rejects control chars and slashes
const PHASES = new Set(["Pending", "Running", "Succeeded", "Failed", "Unknown"]);

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 ? v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : null);
const int = (v: unknown, max = 2_000_000_000): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.trunc(v))) : 0);
const iso = (v: unknown): string | null => { if (typeof v !== "string") return null; const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const nameOf = (v: unknown): string | null => (typeof v === "string" && NAME_RE.test(v) ? v : null);
const arr = (v: unknown, cap: number): unknown[] => (Array.isArray(v) ? v.slice(0, cap) : []);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function parseSnapshot(body: unknown): Snapshot | { fatal: string } {
  const b = obj(body);
  if (!b) return { fatal: "Body must be a JSON object." };
  let dropped = 0;
  const nodes: NodeIn[] = [], namespaces: NamespaceIn[] = [], workloads: WorkloadIn[] = [], pods: PodIn[] = [], events: EventIn[] = [];
  const seen = new Set<string>();
  const once = (key: string) => (seen.has(key) ? false : (seen.add(key), true));

  for (const raw of arr(b.nodes, K8S_LIMITS.nodes)) {
    const n = obj(raw), name = nameOf(n?.name);
    if (!n || !name || !once(`n|${name}`)) { dropped++; continue; }
    nodes.push({ name, ready: n.ready === true, conditions: arr(n.conditions, 10).map((c) => str(c, 40)).filter((c): c is string => c !== null), unschedulable: n.unschedulable === true,
      kubeletVersion: str(n.kubeletVersion, 40), cpuAllocatableM: int(n.cpuAllocatableM), cpuRequestedM: int(n.cpuRequestedM), memAllocatableMb: int(n.memAllocatableMb), memRequestedMb: int(n.memRequestedMb),
      podsAllocatable: int(n.podsAllocatable), podCount: int(n.podCount) });
  }
  for (const raw of arr(b.namespaces, K8S_LIMITS.namespaces)) {
    const n = obj(raw), name = nameOf(n?.name);
    if (!n || !name || !once(`ns|${name}`)) { dropped++; continue; }
    namespaces.push({ name, phase: str(n.phase, 30) ?? "Active" });
  }
  for (const raw of arr(b.workloads, K8S_LIMITS.workloads)) {
    const w = obj(raw), name = nameOf(w?.name), namespace = nameOf(w?.namespace);
    if (!w || !name || !namespace || !(WORKLOAD_KINDS as readonly string[]).includes(String(w.kind)) || !once(`w|${w.kind}|${namespace}|${name}`)) { dropped++; continue; }
    workloads.push({ kind: String(w.kind), namespace, name, desired: int(w.desired, 100000), ready: int(w.ready, 100000), updated: int(w.updated, 100000) });
  }
  for (const raw of arr(b.pods, K8S_LIMITS.pods)) {
    const p = obj(raw), name = nameOf(p?.name), namespace = nameOf(p?.namespace);
    if (!p || !name || !namespace || !once(`p|${namespace}|${name}`)) { dropped++; continue; }
    const ownerKind = (WORKLOAD_KINDS as readonly string[]).includes(String(p.ownerKind)) ? String(p.ownerKind) : null;
    const ownerName = ownerKind ? nameOf(p.ownerName) : null;
    pods.push({ namespace, name, node: nameOf(p.node), phase: PHASES.has(String(p.phase)) ? String(p.phase) : "Unknown", ready: p.ready === true, restarts: int(p.restarts, 1_000_000),
      reason: str(p.reason, 80), ownerKind: ownerName ? ownerKind : null, ownerName, startedAt: iso(p.startedAt) });
  }
  for (const raw of arr(b.events, K8S_LIMITS.events)) {
    const e = obj(raw), reason = str(e?.reason, 80), message = str(e?.message, 500), lastSeen = iso(e?.lastSeen), namespace = str(e?.namespace, 253) ?? "";
    if (!e || !reason || !message || !lastSeen) { dropped++; continue; }
    events.push({ namespace, involvedKind: str(e.involvedKind, 60), involvedName: str(e.involvedName, 253), reason, message, count: Math.max(1, int(e.count, 1_000_000)), lastSeen });
  }
  return { collectorVersion: str(b.collectorVersion, 40), kubernetesVersion: str(b.kubernetesVersion, 40), nodes, namespaces, workloads, pods, events, dropped };
}
