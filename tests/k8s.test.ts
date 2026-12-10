import { describe, expect, it } from "vitest";
import { classifyNode, classifyPod, classifyWorkload, clusterHealth, pastGrace, percent } from "../apps/worker/src/k8s-health";
import { parseSnapshot } from "../src/lib/k8s-ingest";
import { buildClusterView } from "../src/lib/k8s-view";

describe("classifyPod", () => {
  it("flags crash loops, OOM and image pulls as critical", () => {
    for (const reason of ["CrashLoopBackOff", "OOMKilled", "ImagePullBackOff"]) expect(classifyPod({ phase: "Running", ready: false, restarts: 4, reason }).health).toBe("critical");
  });
  it("treats completed pods and healthy pods as ok", () => {
    expect(classifyPod({ phase: "Succeeded", ready: false, restarts: 0, reason: null }).health).toBe("ok");
    expect(classifyPod({ phase: "Running", ready: true, restarts: 0, reason: null }).health).toBe("ok");
  });
  it("warns on running-but-not-ready and unschedulable", () => {
    expect(classifyPod({ phase: "Running", ready: false, restarts: 0, reason: null })).toEqual({ health: "warning", reason: "NotReady" });
    expect(classifyPod({ phase: "Pending", ready: false, restarts: 0, reason: "Unschedulable" }).health).toBe("warning");
  });
  it("fails a Failed pod", () => { expect(classifyPod({ phase: "Failed", ready: false, restarts: 0, reason: null }).health).toBe("critical"); });
});

describe("classifyWorkload", () => {
  const ok = { health: "ok" as const, reason: null };
  it("is healthy when ready == desired or scaled to zero", () => {
    expect(classifyWorkload({ kind: "Deployment", desired: 3, ready: 3 }, [ok]).health).toBe("ok");
    expect(classifyWorkload({ kind: "Deployment", desired: 0, ready: 0 }, []).health).toBe("ok");
  });
  it("is critical with no ready replicas, warning when partial", () => {
    expect(classifyWorkload({ kind: "Deployment", desired: 2, ready: 0 }, []).health).toBe("critical");
    expect(classifyWorkload({ kind: "Deployment", desired: 3, ready: 2 }, [ok]).health).toBe("warning");
  });
  it("escalates a partial rollout with a crash-looping pod and lists the reasons", () => {
    const r = classifyWorkload({ kind: "StatefulSet", desired: 3, ready: 2 }, [{ health: "critical", reason: "OOMKilled" }, ok]);
    expect(r).toEqual({ health: "critical", reasons: ["OOMKilled"] });
  });
});

describe("nodes, clusters, grace", () => {
  it("classifies nodes", () => {
    expect(classifyNode({ ready: false, conditions: [] }).health).toBe("critical");
    expect(classifyNode({ ready: true, conditions: ["MemoryPressure"] })).toEqual({ health: "warning", reason: "MemoryPressure" });
    expect(classifyNode({ ready: true, conditions: [] }).health).toBe("ok");
  });
  it("computes percent and cluster health", () => {
    expect(percent(500, 4000)).toBe(12.5);
    expect(percent(1, 0)).toBeNull();
    const base = { nodes: 3, nodesNotReady: 0, workloads: 5, workloadsUnhealthy: 0, pods: 20, podsUnhealthy: 0 };
    expect(clusterHealth(base)).toBe("ok");
    expect(clusterHealth({ ...base, podsUnhealthy: 1 })).toBe("warning");
    expect(clusterHealth({ ...base, nodesNotReady: 1 })).toBe("critical");
  });
  it("applies the grace period", () => {
    expect(pastGrace(undefined, 1000, 500)).toBe(false);
    expect(pastGrace(400, 1000, 500)).toBe(true);
    expect(pastGrace(600, 1000, 500)).toBe(false);
  });
});

describe("parseSnapshot", () => {
  it("rejects non-objects", () => { expect(parseSnapshot(null)).toEqual({ fatal: "Body must be a JSON object." }); });
  it("drops malformed and duplicate items, clamps numbers, strips control characters", () => {
    const s = parseSnapshot({
      collectorVersion: "0.1.0",
      nodes: [{ name: "n1", ready: true, cpuAllocatableM: -5, conditions: ["MemoryPressure"] }, { name: "n1" }, { name: "bad name/" }],
      workloads: [{ kind: "Deployment", namespace: "prod", name: "web", desired: 3, ready: 1 }, { kind: "CronJob", namespace: "prod", name: "x" }],
      pods: [{ namespace: "prod", name: "web-1", phase: "Weird", ownerKind: "Deployment", ownerName: "web", reason: "Crash\u0000Loop" }, { namespace: "prod", name: "j-1", ownerKind: "Job", ownerName: "j" }],
      events: [{ namespace: "prod", reason: "BackOff", message: "x", lastSeen: "not a date" }, { namespace: "prod", reason: "BackOff", message: "x", lastSeen: "2026-01-01T00:00:00Z" }],
    });
    if ("fatal" in s) throw new Error(s.fatal);
    expect(s.nodes).toHaveLength(1);
    expect(s.nodes[0].cpuAllocatableM).toBe(0);
    expect(s.workloads).toHaveLength(1);
    expect(s.pods[0]).toMatchObject({ phase: "Unknown", ownerKind: "Deployment", reason: "Crash Loop" });
    expect(s.pods[1].ownerKind).toBeNull();
    expect(s.events).toHaveLength(1);
    expect(s.dropped).toBe(4); // dup node, bad node name, CronJob, bad-date event; the Job-owned pod is kept (ownerless)
  });
});

describe("buildClusterView", () => {
  it("rolls pods and workloads up into namespaces, attention and cluster health", () => {
    const pod = (name: string, over: object = {}) => ({ namespace: "prod", name, node: "n1", phase: "Running", ready: true, restarts: 0, reason: null, ownerKind: "Deployment", ownerName: "web", startedAt: null, ...over });
    const v = buildClusterView(
      [{ name: "n1", ready: true, conditions: [], unschedulable: false, kubeletVersion: "v1", cpuAllocatableM: 4000, cpuRequestedM: 1000, memAllocatableMb: 8192, memRequestedMb: 2048, podsAllocatable: 110, podCount: 3 }],
      [{ name: "prod", phase: "Active" }, { name: "empty", phase: "Active" }],
      [{ kind: "Deployment", namespace: "prod", name: "web", desired: 3, ready: 1, updated: 3 }, { kind: "Deployment", namespace: "prod", name: "api", desired: 1, ready: 1, updated: 1 }],
      [pod("web-1"), pod("web-2", { ready: false, phase: "Running", reason: "CrashLoopBackOff" }), pod("web-3", { ready: false })],
    );
    expect(v.attention.map((w) => w.name)).toEqual(["web"]);
    expect(v.attention[0]).toMatchObject({ health: "critical", reasons: ["CrashLoopBackOff", "NotReady"], podCount: 3 });
    expect(v.counts).toMatchObject({ workloads: 2, workloadsUnhealthy: 1, pods: 3, podsUnhealthy: 2 });
    expect(v.namespaces[0]).toMatchObject({ name: "prod", health: "critical", workloadsUnhealthy: 1, podsUnhealthy: 2 });
    expect(v.namespaces.find((n) => n.name === "empty")?.health).toBe("ok");
    expect(v.nodes[0].cpuPercent).toBe(25);
    expect(v.health).toBe("warning");
  });
});
