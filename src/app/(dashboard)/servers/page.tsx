"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { ServerDto } from "@/lib/api-types";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { heartbeatAgeLabel } from "@/lib/status";
import { RANK, dash, num, pct, pctTone, sumCounts } from "@/lib/ui-format";
import { DataTable, type Column, type FilterDef, type FilterValues } from "@/components/DataTable";
import { HealthIndicator } from "@/components/HealthIndicator";
import type { OsFamily } from "@/lib/os-family";
import { OsBadge } from "@/components/OsBadge";
import { HostingTag, StatusTag, statusOptions } from "@/components/Badges";
import { LiveIndicator } from "@/components/LiveIndicator";
import { ServersSubnav } from "@/components/ServersSubnav";
import { ServerCard } from "@/components/ServerCard";
import { ViewToggle } from "@/components/ViewToggle";
import { Dot, SegBar } from "@/components/viz";
import { IconServer } from "@/components/icons";
import { SummaryStrip, SummaryStripSkeleton, type SummaryStripItem } from "@/components/SummaryStrip";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EnrollmentModal } from "@/components/EnrollmentModal";
import { ServerListActions } from "@/components/ServerListActions";
import { useIsAdmin } from "@/components/features/f13-states";

function Pct({ v }: { v: number | null }) {
  const tone = pctTone(v);
  return <span className="mono" style={{ color: tone === "critical" ? "var(--critical-text)" : tone === "warning" ? "var(--warning-text)" : undefined, fontWeight: tone === "good" || tone === "unknown" ? 400 : 700 }}>{pct(v)}</span>;
}
function Counts({ running, failed }: { running: number; failed: number }) {
  return <span className="mono tabular"><span style={{ color: "var(--good-text)" }}>{running}</span> <span className="muted">/</span> <span style={{ color: failed > 0 ? "var(--critical-text)" : "var(--text-faint)", fontWeight: failed > 0 ? 700 : 400 }}>{failed}</span></span>;
}

export default function ServersPage() {
  const router = useRouter();
  const { data, error, reload, mode, lastUpdated, refreshing } = useLiveData(() => api.servers(), "servers");
  const isAdmin = useIsAdmin();
  const [serverToDelete, setServerToDelete] = useState<ServerDto | null>(null);
  const [enrollment, setEnrollment] = useState<{ serverName: string; token: string; expiresAt: string; osFamily: OsFamily | null } | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [view, setViewState] = useState<"cards" | "table">("cards");
  const [filterValues, setFilterValues] = useState<FilterValues>({});

  async function performDelete() {
    if (!serverToDelete) return;
    try { await api.deleteServer(serverToDelete.id); setNotice({ tone: "good", text: `Removed ${serverToDelete.name}.` }); await reload(); }
    catch (e) { setNotice({ tone: "critical", text: e instanceof Error ? e.message : "Could not remove server." }); }
  }

  async function enroll(server: ServerDto) {
    try { const t = await api.createEnrollment(server.id); setEnrollment({ serverName: server.name, token: t.token, expiresAt: t.expiresAt, osFamily: server.osFamily }); }
    catch (e) { setNotice({ tone: "critical", text: e instanceof Error ? e.message : "Could not create enrollment token." }); }
  }

  const rowActions = (r: ServerDto) => (
    <ServerListActions server={r} isAdmin={isAdmin} onRemove={setServerToDelete} onEnroll={(s) => void enroll(s)} onNotice={setNotice} />
  );
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      const v = q.get("view");
      const saved = localStorage.getItem("servers-view");
      const chosenView = v ?? saved;
      if (chosenView === "table" || chosenView === "cards") setViewState(chosenView);

      const health = q.get("health");
      const agent = q.get("agent");
      const hosting = q.get("hosting");
      const next: FilterValues = {};
      if (health) next.health = health;
      if (agent) next.agent = agent;
      if (hosting) next.hosting = hosting;
      if (Object.keys(next).length > 0) {
        setFilterValues((curr) => ({ ...curr, ...next }));
      }
    } catch { /* ignore */ }
  }, []);
  function setView(v: "cards" | "table") {
    setViewState(v);
    try { localStorage.setItem("servers-view", v); } catch { /* ignore */ }
  }

  const columns: Column<ServerDto>[] = [
    { key: "name", header: "Server", sortValue: (r) => r.name, render: (r) => <><Link href={`/servers/${r.id}`} className="link-accent cell-title">{r.name}</Link><span className="cell-sub mono">{r.hostLabel}</span></> },
    { key: "hosting", header: "Hosting", sortValue: (r) => r.environment, render: (r) => <HostingTag value={r.environment} /> },
    { key: "os", header: "OS", sortValue: (r) => r.osFamily ?? "", render: (r) => <OsBadge value={r.osFamily} /> },
    { key: "agent", header: "Agent", sortValue: (r) => RANK.agent[r.agentStatus], render: (r) => <StatusTag kind="agent" value={r.agentStatus} /> },
    { key: "health", header: "Health", sortValue: (r) => RANK.health[r.healthStatus], render: (r) => <HealthIndicator server={r} /> },
    { key: "hb", header: "Last heartbeat", sortValue: (r) => num(r.heartbeatAgeSec) === -1 ? null : r.heartbeatAgeSec, render: (r) => <span className="mono" title={r.lastHeartbeat ?? undefined}>{heartbeatAgeLabel(r.heartbeatAgeSec)}</span> },
    { key: "cpu", header: "CPU", align: "right", sortValue: (r) => r.cpuPercent, render: (r) => <Pct v={r.cpuPercent} /> },
    { key: "mem", header: "Memory", align: "right", sortValue: (r) => r.memPercent, render: (r) => <Pct v={r.memPercent} /> },
    { key: "disk", header: "Disk", align: "right", sortValue: (r) => r.diskPercent, render: (r) => <Pct v={r.diskPercent} /> },
    { key: "docker", header: "Docker run / fail", align: "right", sortValue: (r) => r.docker.failed, render: (r) => <Counts running={r.docker.running} failed={r.docker.failed} /> },
    { key: "services", header: "Services run / fail", align: "right", sortValue: (r) => sumCounts(r.services, r.processes).failed, render: (r) => { const c = sumCounts(r.services, r.processes); return <Counts running={c.running} failed={c.failed} />; } },
    { key: "actions", header: "", align: "right", render: rowActions },
  ];

  const filters: FilterDef<ServerDto>[] = [
    { type: "select", key: "hosting", label: "Hosting", options: [{ value: "aws", label: "AWS" }, { value: "on_prem", label: "On-Prem" }], match: (r, v) => r.environment === v },
    { type: "select", key: "agent", label: "Agent", options: statusOptions("agent"), match: (r, v) => r.agentStatus === v },
    { type: "select", key: "health", label: "Health", options: statusOptions("health"), match: (r, v) => r.healthStatus === v },
  ];

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Servers</h1><p>Every monitored server, AWS and on-prem, in one list.</p></div>
        <div className="page-actions"><LiveIndicator mode={mode} lastUpdated={lastUpdated} error={error} refreshing={refreshing} onRefresh={() => void reload()} /></div>
      </div>
      <ServersSubnav active="list" />
      {notice && <div className={`banner banner-${notice.tone}`} role="status">{notice.text}<Button variant="ghost" size="sm" style={{ marginLeft: "auto" }} onClick={() => setNotice(null)}>Dismiss</Button></div>}
      {!data ? (
        <SummaryStripSkeleton count={4} />
      ) : (
        (() => {
          const n = (h: ServerDto["healthStatus"]) => data.filter((x) => x.healthStatus === h).length;
          const [ok, bad, unk] = [n("healthy"), n("unhealthy"), n("unknown")];
          const awsCount = data.filter((x) => x.environment === "aws").length;
          const onPremCount = data.filter((x) => x.environment === "on_prem").length;
          const isAll = !filterValues.health || filterValues.health === "all";
          const items: SummaryStripItem[] = [
            {
              id: "all",
              label: "servers",
              value: data.length,
              tone: "neutral",
              sub: `${awsCount} AWS · ${onPremCount} On-Prem`,
              onClick: () => setFilterValues((prev) => { const next = { ...prev }; delete next.health; return next; }),
              active: isAll,
              title: "Show all servers",
            },
            {
              id: "healthy",
              label: "healthy",
              value: ok,
              tone: "good",
              sub: `${Math.round((ok / (data.length || 1)) * 100)}%`,
              onClick: () => setFilterValues((prev) => ({ ...prev, health: "healthy" })),
              active: filterValues.health === "healthy",
              title: "Filter healthy servers",
            },
            {
              id: "unhealthy",
              label: "unhealthy",
              value: bad,
              tone: bad > 0 ? "critical" : "good",
              sub: bad > 0 ? "requires attention" : "all passing",
              onClick: () => setFilterValues((prev) => ({ ...prev, health: "unhealthy" })),
              active: filterValues.health === "unhealthy",
              title: "Filter unhealthy servers",
            },
            {
              id: "unknown",
              label: "unknown / stale",
              value: unk,
              tone: unk > 0 ? "warning" : "neutral",
              sub: `${data.filter((x) => x.agentStatus === "connected").length} connected`,
              onClick: () => setFilterValues((prev) => ({ ...prev, health: "unknown" })),
              active: filterValues.health === "unknown",
              title: "Filter servers with unknown health",
            },
          ];
          return <SummaryStrip items={items} />;
        })()
      )}
      <DataTable
        title="Servers" rows={data} error={error} onRetry={() => void reload()} rowKey={(r) => r.id} columns={columns} filters={filters}
        filterValues={filterValues} onFilterValuesChange={setFilterValues}
        searchText={(r) => `${r.name} ${r.hostLabel} ${r.tags.join(" ")} ${dash(r.agent.ip)}`} searchPlaceholder="Search name, host, IP…"
        defaultSort={{ key: "health", dir: "asc" }} view={view} initialPageSize={view === "cards" ? 50 : undefined}
        renderCard={(r) => <ServerCard server={r} actions={rowActions(r)} />}
        onRowClick={(r) => router.push(`/servers/${r.id}`)} rowClassName={(r) => (r.healthStatus === "unhealthy" ? "dt-row-bad" : undefined)}
        emptyIcon={<IconServer className="icon-svg" />} emptyTitle="No servers yet" emptyBody="Add a server under Configuration to start collecting heartbeats and checks." storageKey="servers-list" viewsKey="servers"
        headerActions={<><Link href="/servers/aws" className="link-quiet">AWS CloudWatch view</Link><ViewToggle value={view} onChange={setView} /></>}
      />
      <ConfirmDialog
        open={Boolean(serverToDelete)}
        title="Remove Server"
        description={<span>Remove <strong>&ldquo;{serverToDelete?.name}&rdquo;</strong>? This stops monitoring it, archives all of its checks and metrics, and cuts off its agent.</span>}
        confirmLabel="Remove Server"
        onConfirm={performDelete}
        onClose={() => setServerToDelete(null)}
      />
      {enrollment && <EnrollmentModal {...enrollment} onClose={() => setEnrollment(null)} />}
    </div>
  );
}
