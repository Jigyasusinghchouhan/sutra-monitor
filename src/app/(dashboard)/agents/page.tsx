"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import type { AgentDto } from "@/lib/api-types";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { AGENT_STATUS, heartbeatAgeLabel } from "@/lib/status";
import { RANK, copyText, dash, fmtDateTime, pct, pctTone } from "@/lib/ui-format";
import { DataTable, type Column, type FilterDef } from "@/components/DataTable";
import { HostingTag, StatusTag, statusOptions } from "@/components/Badges";
import { LiveIndicator } from "@/components/LiveIndicator";
import { Dot, Meter, Ring, SegBar, TONE_VAR } from "@/components/viz";
import { Panel } from "@/components/ui";
import { IconWifi } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useIsAdmin } from "@/components/features/f13-states";

function Pct({ v }: { v: number | null }) {
  const tone = pctTone(v);
  return <span className="inline-meter"><Meter value={v} thin label="Usage" /><span className="mono" style={{ color: tone === "critical" ? "var(--critical-text)" : tone === "warning" ? "var(--warning-text)" : undefined }}>{pct(v)}</span></span>;
}

export default function AgentsPage() {
  const router = useRouter();
  const { data, error, reload, mode, lastUpdated, refreshing } = useLiveData(() => api.agents(), "agents");
  const [copied, setCopied] = useState<string | null>(null);
  const isAdmin = useIsAdmin();
  const [agentToDelete, setAgentToDelete] = useState<AgentDto | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "critical"; text: string } | null>(null);

  async function performDelete() {
    if (!agentToDelete) return;
    try { await api.deleteServer(agentToDelete.serverId); setNotice({ tone: "good", text: `Removed ${agentToDelete.serverName}.` }); await reload(); }
    catch (e) { setNotice({ tone: "critical", text: e instanceof Error ? e.message : "Could not remove server." }); }
  }
  const sum = data?.summary;
  const heartbeatRows = useMemo(() => [...(data?.agents ?? [])].filter((a) => a.status !== "pending").sort((x, y) => (y.heartbeatAgeSec ?? 0) - (x.heartbeatAgeSec ?? 0)).slice(0, 10), [data]);

  async function copyHost(a: AgentDto) {
    if (await copyText(a.hostname ?? a.serverName)) { setCopied(a.id); window.setTimeout(() => setCopied((c) => (c === a.id ? null : c)), 1500); }
  }

  const versions = useMemo(() => Array.from(new Set((data?.agents ?? []).map((a) => a.version).filter((v): v is string => !!v))).sort().map((v) => ({ value: v, label: v })), [data]);

  const columns: Column<AgentDto>[] = [
    { key: "agent", header: "Agent", sortValue: (r) => r.hostname ?? r.serverName, render: (r) => <><span className="cell-title mono">{dash(r.hostname)}</span>{r.lastError && <span className="cell-sub" style={{ color: "var(--warning-text)" }} title={r.lastError}>{r.lastError.slice(0, 60)}</span>}</> },
    { key: "server", header: "Server", sortValue: (r) => r.serverName, render: (r) => <Link href={`/servers/${r.serverId}`} className="link-accent cell-title">{r.serverName}</Link> },
    { key: "hosting", header: "Hosting", sortValue: (r) => r.environment, render: (r) => <HostingTag value={r.environment} /> },
    { key: "status", header: "Status", sortValue: (r) => RANK.agent[r.status], render: (r) => <StatusTag kind="agent" value={r.status} /> },
    { key: "version", header: "Version", sortValue: (r) => r.version, render: (r) => <span className="mono">{dash(r.version)}</span> },
    { key: "hb", header: "Last heartbeat", sortValue: (r) => r.heartbeatAgeSec, render: (r) => <span className="mono" title={fmtDateTime(r.lastHeartbeat)}>{heartbeatAgeLabel(r.heartbeatAgeSec)}</span> },
    { key: "ip", header: "IP", sortValue: (r) => r.ip, render: (r) => <span className="mono">{dash(r.ip)}</span> },
    { key: "os", header: "OS", sortValue: (r) => r.os, render: (r) => dash(r.os) },
    { key: "cpu", header: "CPU", sortValue: (r) => r.cpuPercent, render: (r) => <Pct v={r.cpuPercent} /> },
    { key: "mem", header: "Memory", sortValue: (r) => r.memPercent, render: (r) => <Pct v={r.memPercent} /> },
    { key: "disk", header: "Disk", sortValue: (r) => r.diskPercent, render: (r) => <Pct v={r.diskPercent} /> },
    { key: "actions", header: "Actions", align: "right", render: (r) => (
      <span className="cell-actions">
        <Button asChild variant="secondary" size="sm"><Link href={`/servers/${r.serverId}`}>Open server</Link></Button>
        <Button type="button" variant="secondary" size="sm" onClick={() => void copyHost(r)} aria-label={`Copy hostname of ${r.serverName}`}>{copied === r.id ? "Copied" : "Copy hostname"}</Button>
        {isAdmin && <Button type="button" variant="danger" size="sm" onClick={() => setAgentToDelete(r)} aria-label={`Remove ${r.serverName}`}>Remove</Button>}
      </span>
    ) },
  ];
  const filters: FilterDef<AgentDto>[] = [
    { type: "select", key: "status", label: "Status", options: statusOptions("agent"), match: (r, v) => r.status === v },
    { type: "select", key: "hosting", label: "Hosting", options: [{ value: "aws", label: "AWS" }, { value: "on_prem", label: "On-Prem" }], match: (r, v) => r.environment === v },
    { type: "select", key: "version", label: "Version", options: versions, match: (r, v) => r.version === v },
  ];

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Agents</h1><p>Connectivity and resource use of every monitoring agent.</p></div>
        <div className="page-actions"><LiveIndicator mode={mode} lastUpdated={lastUpdated} error={error} refreshing={refreshing} onRefresh={() => void reload()} /></div>
      </div>
      {notice && <div className={`banner banner-${notice.tone}`} role="status">{notice.text}<Button variant="ghost" size="sm" style={{ marginLeft: "auto" }} onClick={() => setNotice(null)}>Dismiss</Button></div>}
      <div className="dash-grid">
        <Panel title="Connectivity" className="span-4">
          {!sum ? <Skeleton style={{ height: 120 }} /> : (
            <div className="conn">
              <Ring value={sum.total ? (sum.healthy / sum.total) * 100 : 0} tone={sum.offline > 0 ? "critical" : sum.stale > 0 ? "warning" : "good"} size={96} stroke={9}>
                <span className="ring-big tabular">{sum.healthy}<small>/{sum.total}</small></span>
              </Ring>
              <div className="conn-legend">
                <span className="legend-row"><Dot tone="good" />{AGENT_STATUS.connected.label}<b className="tabular">{sum.healthy}</b></span>
                <span className="legend-row"><Dot tone="warning" />{AGENT_STATUS.stale.label}<b className="tabular">{sum.stale}</b></span>
                <span className="legend-row"><Dot tone="critical" />{AGENT_STATUS.offline.label}<b className="tabular">{sum.offline}</b></span>
                {sum.pending > 0 && <span className="legend-row"><Dot tone="unknown" />{AGENT_STATUS.pending.label}<b className="tabular">{sum.pending}</b></span>}
              </div>
            </div>
          )}
        </Panel>
        <Panel title="Heartbeat age" sub="longest silence first · log scale" className="span-8">
          {!data ? <Skeleton style={{ height: 120 }} /> : heartbeatRows.length === 0 ? <div className="chart-empty">No agents have reported yet.</div> : (
            <ul className="hb-list two-col">
              {heartbeatRows.map((a) => {
                const age = a.heartbeatAgeSec ?? 0;
                const w = Math.max(4, Math.min(100, (Math.log10(age + 1) / Math.log10(86_400)) * 100));
                return (
                  <li key={a.id}>
                    <Link href={`/servers/${a.serverId}`} className="hb-row">
                      <span className="hb-name truncate">{a.serverName}</span>
                      <span className="hb-track"><span className="hb-fill" style={{ width: `${w}%`, background: TONE_VAR[AGENT_STATUS[a.status].tone] }} /></span>
                      <span className="hb-age mono">{heartbeatAgeLabel(a.heartbeatAgeSec).replace(" ago", "")}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {sum && <div style={{ marginTop: 14 }}><SegBar height={6} segments={[{ value: sum.healthy, tone: "good", label: "connected" }, { value: sum.stale, tone: "warning", label: "stale" }, { value: sum.offline, tone: "critical", label: "offline" }, { value: sum.pending, tone: "unknown", label: "pending" }]} /></div>}
        </Panel>
      </div>
      <DataTable title="Agents" rows={data?.agents ?? null} error={error} onRetry={() => void reload()} rowKey={(r) => r.id} columns={columns} filters={filters}
        searchText={(r) => `${r.serverName} ${r.hostname ?? ""} ${r.ip ?? ""} ${r.os ?? ""}`} searchPlaceholder="Search agent, server, IP…" defaultSort={{ key: "status", dir: "asc" }}
        onRowClick={(r) => router.push(`/servers/${r.serverId}`)} rowClassName={(r) => (r.status === "offline" ? "dt-row-bad" : undefined)} emptyIcon={<IconWifi className="icon-svg" />} emptyTitle="No agents yet" emptyBody="Add a server and install its agent to see it here." storageKey="agents" viewsKey="agents" />
      <ConfirmDialog
        open={Boolean(agentToDelete)}
        title="Remove Server"
        description={<span>Remove <strong>&ldquo;{agentToDelete?.serverName}&rdquo;</strong> and its agent? This stops monitoring it, archives all of its checks and metrics, and cuts off the agent&rsquo;s access.</span>}
        confirmLabel="Remove Server"
        onConfirm={performDelete}
        onClose={() => setAgentToDelete(null)}
      />
    </div>
  );
}
