"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { StatusBadge, ErrorState, EmptyState } from "@/components/ui";
import { AreaChart } from "@/components/Chart";
import { IconServer, IconDatabase, IconAlertTriangle, IconX, IconCpu, IconHardDrive, IconWifiOff, IconGlobe, IconClock, IconZap, IconArrowDown, IconArrowUp, IconImage } from "@/components/icons";
import { useAutoRefresh } from "@/lib/useAutoRefresh";
import { RefreshControls } from "@/components/RefreshControls";
import { usePagination } from "@/lib/usePagination";
import { Pagination } from "@/components/Pagination";
import type { Instance, RdsInstance } from "@/lib/aws-service";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { TabBar } from "@/components/TabBar";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

const ALL_TAB = "All regions";
const TOP5_TAB = "Top 5 by CPU";

type AwsInstance = Instance | RdsInstance;

function DetailRow({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "10px 16px", borderBottom: "1px solid var(--border)" }}>
      <span style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--text-faint)", fontSize: 11.5 }}>{icon}{label}</span>
      <span className="mono" style={{ fontSize: 12, fontWeight: 600, textAlign: "right", wordBreak: "break-word" }}>{value}</span>
    </div>
  );
}

type Thresholds = Record<"cpu" | "memory" | "storage", { warningPct: number; criticalPct: number }>;
const DEFAULT_THRESHOLDS: Thresholds = {
  cpu: { warningPct: 80, criticalPct: 90 },
  memory: { warningPct: 80, criticalPct: 90 },
  storage: { warningPct: 80, criticalPct: 90 },
};

function metricLabel(value: number | null, unavailableReason: "agent_missing" | null | undefined, decimals: number): string {
  if (value != null) return `${value.toFixed(decimals)}%`;
  return unavailableReason === "agent_missing" ? "Agent missing" : "No data yet";
}

function healthOf(instance: AwsInstance, thresholds: Thresholds): "good" | "warning" | "critical" {
  const cpu = instance.cpu ?? 0;
  if (instance.type === "ec2") {
    const memory = instance.memory ?? 0;
    const disk = instance.disk_percent ?? 0;
    if (instance.status === "error" || cpu > thresholds.cpu.criticalPct || memory > thresholds.memory.criticalPct || disk > thresholds.storage.criticalPct) return "critical";
    if (cpu > thresholds.cpu.warningPct || memory > thresholds.memory.warningPct || disk > thresholds.storage.warningPct) return "warning";
    return "good";
  }
  const storagePct = instance.storage_total > 0 ? (instance.storage / instance.storage_total) * 100 : 0;
  if (instance.status === "error" || cpu > thresholds.cpu.criticalPct || storagePct > thresholds.storage.criticalPct) return "critical";
  if (cpu > thresholds.cpu.warningPct || storagePct > thresholds.storage.warningPct) return "warning";
  return "good";
}

export default function AwsServersPage() {
  const [ec2Instances, setEc2Instances] = useState<Instance[]>([]);
  const [rdsInstances, setRdsInstances] = useState<RdsInstance[]>([]);
  const [regions, setRegions] = useState<string[]>([]);
  const [regionFilter, setRegionFilter] = useState<string>(TOP5_TAB);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<AwsInstance | null>(null);
  const [thresholds, setThresholds] = useState<Thresholds>(DEFAULT_THRESHOLDS);

  useEffect(() => {
    fetch("/api/thresholds").then((r) => r.json()).then((p: { thresholds?: { metric: "cpu" | "memory" | "storage"; warningPct: number; criticalPct: number }[] }) => {
      if (!p.thresholds) return;
      setThresholds((current) => {
        const next = { ...current };
        for (const t of p.thresholds!) next[t.metric] = { warningPct: t.warningPct, criticalPct: t.criticalPct };
        return next;
      });
    }).catch(() => undefined);
  }, []);

  // Regions are fetched lazily, inside fetchData itself, rather than in a separate effect gating
  // on `regions` state — that used to race: useAutoRefresh fires its first fetch immediately on
  // mount, which could easily land before the separate regions effect had resolved, silently
  // skipping the very first real attempt (regions.length === 0 looked identical to "no instances").
  // Caching in a ref (not state) means no dependency/identity churn on fetchData either.
  const regionsRef = useRef<string[] | null>(null);

  const fetchData = useCallback(async () => {
    if (!regionsRef.current) {
      const regionsResponse = await fetch("/api/aws/regions");
      if (!regionsResponse.ok) throw new Error("Unable to load AWS regions.");
      const regionsPayload = await regionsResponse.json() as { regions?: string[] };
      regionsRef.current = regionsPayload.regions ?? [];
      setRegions(regionsRef.current);
    }
    if (regionsRef.current.length === 0) { setLoaded(true); return; }
    const response = await fetch("/api/aws", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ regions: regionsRef.current }),
    });
    if (!response.ok) throw new Error("Unable to reach AWS CloudWatch.");
    const payload = await response.json() as { ec2Instances: Instance[]; rdsInstances: RdsInstance[] };
    setEc2Instances(payload.ec2Instances ?? []);
    setRdsInstances(payload.rdsInstances ?? []);
    setLoaded(true);
  }, []);

  const refreshState = useAutoRefresh(fetchData);
  const error = Boolean(refreshState.lastError) && !loaded;

  const all: AwsInstance[] = [...ec2Instances, ...rdsInstances];

  const instancesForFilter = (): AwsInstance[] => {
    if (regionFilter === TOP5_TAB) return [...all].sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0)).slice(0, 5);
    if (regionFilter === ALL_TAB) return [...all].sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0));
    return all.filter((i) => i.region === regionFilter);
  };

  const visible = instancesForFilter();
  const criticalCount = all.filter((i) => healthOf(i, thresholds) === "critical").length;
  const { page, setPage, pageSize, setPageSize, pageCount, pageItems, totalItems } = usePagination(visible);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
            <h1 style={{ margin: 0 }}>AWS CloudWatch</h1>
            <span className="env-chip"><span className="dot" />Production</span>
          </div>
          <p>Live EC2 and RDS telemetry via CloudWatch — production instances only (regions configured via MONITOR_AWS_REGIONS).</p>
        </div>
        <div className="page-actions"><Button asChild variant="ghost" size="sm"><Link href="/servers">Back to servers</Link></Button><RefreshControls {...refreshState} /></div>
      </div>

      <div className="metric-row">
        <div className="metric-tile"><div className="label">EC2 Instances</div><div className="value tabular">{ec2Instances.length}</div></div>
        <div className="metric-tile"><div className="label">RDS Instances</div><div className="value tabular">{rdsInstances.length}</div></div>
        <div className="metric-tile"><div className="label">Total Monitored</div><div className="value tabular">{all.length}</div></div>
        <div className="metric-tile"><div className="label">Critical</div><div className={`value tabular ${criticalCount ? "critical" : "good"}`}>{criticalCount}</div></div>
      </div>

      <TabBar label="Regions" active={regionFilter} onChange={setRegionFilter} tabs={[ALL_TAB, ...regions, TOP5_TAB].map((tab) => ({ id: tab, label: tab }))} />

      {error && <ErrorState message="Unable to reach AWS CloudWatch." onRetry={refreshState.refresh} details={refreshState.lastError} />}

      {!error && loaded && visible.length === 0 && (
        <Card><EmptyState icon={<IconServer className="icon-svg" />} title="No instances found" body="No EC2 or RDS instances were discovered for this filter." /></Card>
      )}

      {!error && visible.length > 0 && (
        <div className="aws-instance-grid">
          {pageItems.map((instance) => {
            const health = healthOf(instance, thresholds);
            const isEc2 = instance.type === "ec2";
            const storagePct = !isEc2 && instance.storage_total > 0 ? (instance.storage / instance.storage_total) * 100 : 0;
            return (
              <Card
                key={`${instance.type}-${instance.region}-${instance.id}`}
                className="row-link"
                style={{ padding: 16, cursor: "pointer", borderColor: health !== "good" ? `var(--${health === "critical" ? "critical" : "warning"}-border)` : undefined }}
                onClick={() => setSelected(instance)}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    {isEc2 ? <IconServer className="icon-svg" /> : <IconDatabase className="icon-svg" />}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{instance.name}</div>
                      <div className="mono" style={{ color: "var(--text-faint)", fontSize: 10.5 }}>{instance.id} &middot; {instance.region}</div>
                      <div className="mono" style={{ color: "var(--text-faint)", fontSize: 10.5 }}>
                        {isEc2 ? (instance.instanceType ?? "-") : (instance.instanceClass ?? "-")}
                        {isEc2 && (instance.publicIp || instance.privateIp) ? ` · ${instance.publicIp ?? instance.privateIp}` : ""}
                      </div>
                    </div>
                  </div>
                  <StatusBadge status={health} label={instance.status.toUpperCase()} />
                </div>

                <div style={{ display: "grid", gridTemplateColumns: isEc2 ? "repeat(3,1fr)" : "repeat(2,1fr)", gap: 8, marginTop: 14 }}>
                  <div><div style={{ color: "var(--text-faint)", fontSize: 10 }}>CPU</div><div className="mono" style={{ fontSize: 13, fontWeight: 600 }}>{instance.cpu != null ? `${instance.cpu.toFixed(0)}%` : "N/A"}</div></div>
                  {isEc2 ? (
                    <>
                      <div><div style={{ color: "var(--text-faint)", fontSize: 10 }}>Memory</div><div className="mono" style={{ fontSize: 13, fontWeight: 600 }}>{metricLabel(instance.memory, instance.memoryUnavailableReason, 0)}</div></div>
                      <div><div style={{ color: "var(--text-faint)", fontSize: 10 }}>Disk</div><div className="mono" style={{ fontSize: 13, fontWeight: 600 }}>{metricLabel(instance.disk_percent, instance.diskUnavailableReason, 0)}</div></div>
                    </>
                  ) : (
                    <div><div style={{ color: "var(--text-faint)", fontSize: 10 }}>Storage</div><div className="mono" style={{ fontSize: 13, fontWeight: 600 }}>{storagePct.toFixed(0)}%</div></div>
                  )}
                </div>

                <div className="spark-wrap" style={{ marginTop: 12 }}>
                  <AreaChart data={instance.cpuHistory.map((h) => h.value)} color={health === "critical" ? "var(--critical)" : health === "warning" ? "var(--warning)" : "var(--accent)"} height={48} />
                </div>

                {health === "critical" && (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 10, padding: "8px 10px", background: "var(--critical-wash)", border: "1px solid var(--critical-border)", borderRadius: 7, color: "var(--critical-text)", fontSize: 11, fontWeight: 700, textTransform: "uppercase" }}>
                    <IconAlertTriangle className="icon-svg" style={{ width: 13, height: 13 }} /> View incident details
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
      {!error && visible.length > 0 && <Pagination page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} pageCount={pageCount} totalItems={totalItems} />}

      {selected && (
        <Dialog open onOpenChange={(open) => { if (!open) setSelected(null); }}>
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <section className="modal" style={{ maxWidth: 560 }}>
              <div className="modal-head">
                <DialogTitle variant="Sutra">{selected.name}</DialogTitle>
                <Button variant="icon" aria-label="Close" onClick={() => setSelected(null)}><IconX /></Button>
              </div>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <StatusBadge status={healthOf(selected, thresholds)} label={selected.status.toUpperCase()} withIcon />
                  <span className="mono" style={{ color: "var(--text-faint)", fontSize: 11.5 }}>{selected.id} &middot; {selected.region}</span>
                </div>

                {selected.status === "error" && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--critical-text)", fontSize: 12.5 }}>
                    <IconWifiOff className="icon-svg" /> This resource is reporting an error state.
                  </div>
                )}

                <div className="metric-row-2" style={{ gap: 10 }}>
                  <div className="metric-tile"><div className="label"><IconCpu className="icon-svg" style={{ width: 11, height: 11 }} /> CPU</div><div className="value tabular">{selected.cpu != null ? `${selected.cpu.toFixed(1)}%` : "N/A"}</div></div>
                  {selected.type === "ec2" ? (
                    <>
                      <div className="metric-tile"><div className="label">Memory</div><div className="value tabular" style={{ fontSize: selected.memory != null ? undefined : 15 }}>{metricLabel(selected.memory, selected.memoryUnavailableReason, 1)}</div></div>
                      <div className="metric-tile"><div className="label"><IconHardDrive className="icon-svg" style={{ width: 11, height: 11 }} /> Disk</div><div className="value tabular" style={{ fontSize: selected.disk_percent != null ? undefined : 15 }}>{metricLabel(selected.disk_percent, selected.diskUnavailableReason, 1)}</div></div>
                      <div className="metric-tile"><div className="label">Instance Type</div><div className="value tabular" style={{ fontSize: 15 }}>{selected.instanceType ?? "N/A"}</div></div>
                    </>
                  ) : (
                    <>
                      <div className="metric-tile"><div className="label"><IconHardDrive className="icon-svg" style={{ width: 11, height: 11 }} /> Storage</div><div className="value tabular">{selected.storage_total > 0 ? `${((selected.storage / selected.storage_total) * 100).toFixed(1)}%` : "N/A"}</div></div>
                      <div className="metric-tile"><div className="label">Connections</div><div className="value tabular">{selected.connections ?? "N/A"}</div></div>
                      <div className="metric-tile"><div className="label">Engine</div><div className="value tabular" style={{ fontSize: 15 }}>{selected.engine ?? "N/A"} {selected.engineVersion ?? ""}</div></div>
                    </>
                  )}
                </div>

                <Card style={{ padding: 0 }}>
                  <CardHeader><h2>Details</h2></CardHeader>
                  <div className="form-grid-2" style={{ gap: 0 }}>
                    {selected.type === "ec2" ? (
                      <>
                        <DetailRow icon={<IconGlobe className="icon-svg" style={{ width: 12, height: 12 }} />} label="Public IP" value={selected.publicIp ?? "None"} />
                        <DetailRow icon={<IconGlobe className="icon-svg" style={{ width: 12, height: 12 }} />} label="Private IP" value={selected.privateIp ?? "N/A"} />
                        <DetailRow icon={<IconImage className="icon-svg" style={{ width: 12, height: 12 }} />} label="AMI" value={selected.imageId ?? "N/A"} />
                        <DetailRow icon={<IconClock className="icon-svg" style={{ width: 12, height: 12 }} />} label="Launched" value={selected.launchTime ? new Date(selected.launchTime).toLocaleString() : "N/A"} />
                        <DetailRow icon={<IconZap className="icon-svg" style={{ width: 12, height: 12 }} />} label="Load average" value={selected.load1 != null ? selected.load1.toFixed(2) : "N/A"} />
                        <DetailRow icon={<IconArrowDown className="icon-svg" style={{ width: 12, height: 12 }} />} label="Network in" value={`${selected.networkIn.toFixed(2)} Mbps`} />
                        <DetailRow icon={<IconArrowUp className="icon-svg" style={{ width: 12, height: 12 }} />} label="Network out" value={`${selected.networkOut.toFixed(2)} Mbps`} />
                      </>
                    ) : (
                      <>
                        <DetailRow icon={<IconCpu className="icon-svg" style={{ width: 12, height: 12 }} />} label="Instance class" value={selected.instanceClass ?? "N/A"} />
                        <DetailRow icon={<IconHardDrive className="icon-svg" style={{ width: 12, height: 12 }} />} label="Allocated storage" value={`${selected.storage_total} GB`} />
                        <DetailRow icon={<IconArrowDown className="icon-svg" style={{ width: 12, height: 12 }} />} label="Read IOPS" value={selected.readIops.toFixed(0)} />
                        <DetailRow icon={<IconArrowUp className="icon-svg" style={{ width: 12, height: 12 }} />} label="Write IOPS" value={selected.writeIops.toFixed(0)} />
                      </>
                    )}
                  </div>
                </Card>

                <div className="chart-frame">
                  <div className="chart-frame-head"><h3>CPU &middot; last hour</h3></div>
                  <AreaChart data={selected.cpuHistory.map((h) => h.value)} color="var(--accent)" height={140} />
                </div>
              </div>
              <div className="modal-foot">
                <Button asChild variant="secondary"><Link href="/configuration?tab=thresholds">View uptime history</Link></Button>
                <Button variant="primary" onClick={() => setSelected(null)}>Close</Button>
              </div>
            </section>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
