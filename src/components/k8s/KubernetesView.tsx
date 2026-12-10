"use client";

import { useCallback, useEffect, useState } from "react";
import { Panel, EmptyState, ErrorState, StatusPill, type Status } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { useIsAdmin } from "@/components/features/f13-states";
import type { K8sHealth } from "../../../apps/worker/src/k8s-health";
import type { NamespaceView, NodeView, PodView, WorkloadView } from "@/lib/k8s-view";

type ClusterSummary = {
  id: string; name: string; lastSeenAt: string | null; collectorVersion: string | null; kubernetesVersion: string | null; lastError: string | null; stale: boolean;
  health: K8sHealth | "unknown"; nodes: number; nodesNotReady: number; workloads: number; workloadsUnhealthy: number; pods: number; podsUnhealthy: number; namespaces: number;
};
type Detail = {
  cluster: { id: string; name: string; lastSeenAt: string | null; lastError: string | null };
  counts: { nodes: number; nodesNotReady: number; workloads: number; workloadsUnhealthy: number; pods: number; podsUnhealthy: number };
  health: K8sHealth; nodes: NodeView[]; namespaces: NamespaceView[]; attention: WorkloadView[];
  events: Array<{ namespace: string; involvedKind: string | null; involvedName: string | null; reason: string; message: string; count: number; lastSeen: string }>;
  workloads?: WorkloadView[]; pods?: PodView[];
};

const tone = (h: K8sHealth | "unknown"): Status => (h === "ok" ? "good" : h === "warning" ? "warning" : h === "critical" ? "critical" : "unknown");
const label = (h: K8sHealth | "unknown") => (h === "ok" ? "Healthy" : h === "warning" ? "Degraded" : h === "critical" ? "Critical" : "No data");
const ago = (iso: string | null) => { if (!iso) return "never"; const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000)); return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: "no-store" });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${r.status})`);
  return body as T;
}

export function KubernetesView() {
  const isAdmin = useIsAdmin();
  const [clusters, setClusters] = useState<ClusterSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clusterId, setClusterId] = useState<string | null>(null);
  const [namespace, setNamespace] = useState<string | null>(null);
  const [workload, setWorkload] = useState<string | null>(null); // "Kind/name"
  const [detail, setDetail] = useState<Detail | null>(null);
  const [newName, setNewName] = useState("");
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadClusters = useCallback(async () => {
    try { setClusters((await getJson<{ clusters: ClusterSummary[] }>("/api/k8s/clusters")).clusters); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load clusters."); }
  }, []);
  const loadDetail = useCallback(async () => {
    if (!clusterId) { setDetail(null); return; }
    const qs = new URLSearchParams(); if (namespace) qs.set("namespace", namespace); if (workload) qs.set("workload", workload);
    try { setDetail(await getJson<Detail>(`/api/k8s/clusters/${clusterId}?${qs}`)); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load the cluster."); }
  }, [clusterId, namespace, workload]);

  useEffect(() => { void loadClusters(); const t = window.setInterval(() => { if (!document.hidden) void loadClusters(); }, 30_000); return () => window.clearInterval(t); }, [loadClusters]);
  useEffect(() => { void loadDetail(); const t = window.setInterval(() => { if (!document.hidden) void loadDetail(); }, 30_000); return () => window.clearInterval(t); }, [loadDetail]);

  async function createCluster() {
    setNotice(null);
    try {
      const r = await fetch("/api/k8s/clusters", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: newName }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? `Request failed (${r.status})`);
      setCreated({ name: body.name, token: body.token }); setNewName(""); await loadClusters();
    } catch (e) { setNotice(e instanceof Error ? e.message : "Could not add the cluster."); }
  }
  async function removeCluster(c: ClusterSummary) {
    if (!window.confirm(`Remove cluster "${c.name}"? Its collector is cut off and its inventory deleted.`)) return;
    try {
      const r = await fetch(`/api/k8s/clusters/${c.id}`, { method: "DELETE" });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${r.status})`);
      if (clusterId === c.id) { setClusterId(null); setNamespace(null); setWorkload(null); }
      await loadClusters();
    } catch (e) { setNotice(e instanceof Error ? e.message : "Could not remove the cluster."); }
  }

  const crumb = (
    <nav aria-label="Breadcrumb" style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <Button type="button" variant="secondary" size="sm" onClick={() => { setClusterId(null); setNamespace(null); setWorkload(null); }}>Clusters</Button>
      {detail && <Button type="button" variant="secondary" size="sm" onClick={() => { setNamespace(null); setWorkload(null); }}>{detail.cluster.name}</Button>}
      {namespace && <Button type="button" variant="secondary" size="sm" onClick={() => setWorkload(null)}>{namespace}</Button>}
      {workload && <span className="mono">{workload}</span>}
    </nav>
  );

  return (
    <div className="page">
      <div className="page-head"><div><h1>Kubernetes</h1><p>Cluster health from the in-cluster collector: nodes, namespaces, workloads and pods.</p></div></div>
      {notice && <div role="alert" className="error-state"><strong>{notice}</strong></div>}
      {error && <ErrorState message={error} onRetry={() => { void loadClusters(); void loadDetail(); }} />}

      {!clusterId && (
        <>
          <Panel title="Clusters" count={clusters?.length ?? 0}>
            {clusters === null ? <p>Loading…</p> : clusters.length === 0 ? (
              <EmptyState title="No clusters yet" description={isAdmin ? "Add a cluster below, then install the collector with the Helm chart (docs/KUBERNETES.md)." : "Ask an administrator to add a cluster."} />
            ) : (
              <div className="table-wrap"><table>
                <thead><tr><th>Cluster</th><th>Health</th><th>Nodes</th><th>Workloads</th><th>Pods</th><th>Last report</th><th /></tr></thead>
                <tbody>{clusters.map((c) => (
                  <tr key={c.id}>
                    <td><button type="button" className="link-accent cell-title" onClick={() => setClusterId(c.id)}>{c.name}</button>{c.lastError && <span className="cell-sub" style={{ color: "var(--warning-text)" }}>{c.lastError}</span>}</td>
                    <td><StatusPill status={tone(c.health)} label={c.stale && c.lastSeenAt ? "Collector silent" : label(c.health)} size="sm" /></td>
                    <td className="mono">{c.nodes - c.nodesNotReady}/{c.nodes} ready</td>
                    <td className="mono">{c.workloads - c.workloadsUnhealthy}/{c.workloads} healthy</td>
                    <td className="mono">{c.pods - c.podsUnhealthy}/{c.pods} healthy</td>
                    <td className="mono">{ago(c.lastSeenAt)}</td>
                    <td style={{ textAlign: "right" }}>{isAdmin && <Button type="button" variant="danger" size="sm" onClick={() => void removeCluster(c)} aria-label={`Remove ${c.name}`}>Remove</Button>}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </Panel>
          {isAdmin && (
            <Panel title="Add a cluster">
              <form onSubmit={(e) => { e.preventDefault(); void createCluster(); }} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input aria-label="Cluster name" className="input" placeholder="prod-eu-1" value={newName} maxLength={80} onChange={(e) => setNewName(e.target.value)} />
                <Button type="submit" disabled={!newName.trim()}>Create cluster token</Button>
              </form>
              {created && (
                <div role="status" style={{ marginTop: 12 }}>
                  <p>Token for <strong>{created.name}</strong> (shown once; copy it now):</p>
                  <pre className="mono" style={{ overflowX: "auto" }}>{created.token}</pre>
                  <pre className="mono" style={{ overflowX: "auto" }}>{`helm install sutra-k8s-collector deploy/helm/sutra-k8s-collector \\\n  --namespace sutra-monitoring --create-namespace \\\n  --set sutra.url=${typeof window !== "undefined" ? window.location.origin : ""} \\\n  --set sutra.token=${created.token}`}</pre>
                </div>
              )}
            </Panel>
          )}
        </>
      )}

      {clusterId && detail && (
        <>
          {crumb}
          <Panel title={detail.cluster.name} sub={`last report ${ago(detail.cluster.lastSeenAt)}`}
            actions={<StatusPill status={tone(detail.health)} label={label(detail.health)} />}>
            <p className="mono">Nodes {detail.counts.nodes - detail.counts.nodesNotReady}/{detail.counts.nodes} ready · Workloads {detail.counts.workloads - detail.counts.workloadsUnhealthy}/{detail.counts.workloads} healthy · Pods {detail.counts.pods - detail.counts.podsUnhealthy}/{detail.counts.pods} healthy</p>
            {detail.cluster.lastError && <p style={{ color: "var(--warning-text)" }}>Last ingest error: {detail.cluster.lastError}</p>}
          </Panel>

          {!namespace && (
            <>
              <Panel title="Needs attention" count={detail.attention.length}>
                {detail.attention.length === 0 ? <EmptyState compact tone="positive" title="All workloads healthy" /> : (
                  <div className="table-wrap"><table><thead><tr><th>Workload</th><th>Ready</th><th>Reason</th></tr></thead><tbody>
                    {detail.attention.map((w) => (
                      <tr key={`${w.kind}/${w.namespace}/${w.name}`}>
                        <td><button type="button" className="link-accent" onClick={() => { setNamespace(w.namespace); setWorkload(`${w.kind}/${w.name}`); }}>{w.kind} {w.namespace}/{w.name}</button></td>
                        <td className="mono">{w.ready}/{w.desired}</td><td><StatusPill status={tone(w.health)} label={w.reasons.join(", ") || label(w.health)} size="sm" /></td>
                      </tr>))}
                  </tbody></table></div>
                )}
              </Panel>
              <Panel title="Nodes" count={detail.nodes.length}>
                <div className="table-wrap"><table><thead><tr><th>Node</th><th>Status</th><th>CPU requested</th><th>Memory requested</th><th>Pods</th><th>Kubelet</th></tr></thead><tbody>
                  {detail.nodes.map((n) => (
                    <tr key={n.name}><td className="mono">{n.name}{n.unschedulable ? " (cordoned)" : ""}</td>
                      <td><StatusPill status={tone(n.health)} label={n.healthReason ?? "Ready"} size="sm" /></td>
                      <td className="mono">{n.cpuRequestedM}m / {n.cpuAllocatableM}m{n.cpuPercent !== null ? ` (${n.cpuPercent}%)` : ""}</td>
                      <td className="mono">{n.memRequestedMb} / {n.memAllocatableMb} MiB{n.memPercent !== null ? ` (${n.memPercent}%)` : ""}</td>
                      <td className="mono">{n.podCount}/{n.podsAllocatable}</td><td className="mono">{n.kubeletVersion ?? "-"}</td></tr>))}
                </tbody></table></div>
              </Panel>
              <Panel title="Namespaces" count={detail.namespaces.length}>
                <div className="table-wrap"><table><thead><tr><th>Namespace</th><th>Health</th><th>Workloads</th><th>Pods</th></tr></thead><tbody>
                  {detail.namespaces.map((n) => (
                    <tr key={n.name}><td><button type="button" className="link-accent" onClick={() => setNamespace(n.name)}>{n.name}</button></td>
                      <td><StatusPill status={tone(n.health)} label={label(n.health)} size="sm" /></td>
                      <td className="mono">{n.workloads - n.workloadsUnhealthy}/{n.workloads} healthy</td><td className="mono">{n.pods - n.podsUnhealthy}/{n.pods} healthy</td></tr>))}
                </tbody></table></div>
              </Panel>
            </>
          )}

          {namespace && !workload && detail.workloads && (
            <Panel title={`Workloads in ${namespace}`} count={detail.workloads.length}>
              {detail.workloads.length === 0 ? <EmptyState compact title="No workloads in this namespace" /> : (
                <div className="table-wrap"><table><thead><tr><th>Workload</th><th>Kind</th><th>Ready</th><th>Health</th></tr></thead><tbody>
                  {detail.workloads.map((w) => (
                    <tr key={`${w.kind}/${w.name}`}><td><button type="button" className="link-accent" onClick={() => setWorkload(`${w.kind}/${w.name}`)}>{w.name}</button></td><td>{w.kind}</td>
                      <td className="mono">{w.ready}/{w.desired}</td><td><StatusPill status={tone(w.health)} label={w.reasons.join(", ") || label(w.health)} size="sm" /></td></tr>))}
                </tbody></table></div>
              )}
            </Panel>
          )}

          {namespace && detail.pods && (
            <Panel title={workload ? `Pods of ${workload}` : `Pods in ${namespace}`} count={detail.pods.length}>
              {detail.pods.length === 0 ? <EmptyState compact title="No pods" /> : (
                <div className="table-wrap"><table><thead><tr><th>Pod</th><th>Phase</th><th>Ready</th><th>Restarts</th><th>Reason</th><th>Node</th></tr></thead><tbody>
                  {detail.pods.map((p) => (
                    <tr key={p.name}><td className="mono">{p.name}</td><td>{p.phase}</td><td>{p.ready ? "yes" : "no"}</td><td className="mono">{p.restarts}</td>
                      <td>{p.healthReason ? <StatusPill status={tone(p.health)} label={p.healthReason} size="sm" /> : "-"}</td><td className="mono">{p.node ?? "-"}</td></tr>))}
                </tbody></table></div>
              )}
            </Panel>
          )}

          <Panel title="Recent warning events" count={detail.events.length}>
            {detail.events.length === 0 ? <EmptyState compact tone="positive" title="No recent warnings" /> : (
              <div className="table-wrap"><table><thead><tr><th>When</th><th>Object</th><th>Reason</th><th>Message</th></tr></thead><tbody>
                {detail.events.map((e, i) => (
                  <tr key={i}><td className="mono">{ago(e.lastSeen)}</td><td className="mono">{e.involvedKind} {e.namespace ? `${e.namespace}/` : ""}{e.involvedName}</td><td>{e.reason}{e.count > 1 ? ` ×${e.count}` : ""}</td><td>{e.message}</td></tr>))}
              </tbody></table></div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
