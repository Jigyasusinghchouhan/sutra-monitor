"use client";

import { useState } from "react";
import { api } from "@/lib/api-client";
import type { LiveData } from "@/lib/useLiveData";
import type { HostDto } from "@/lib/api-types";
import type { OsFamily } from "@/lib/os-family";
import { OS_FAMILY_EMOJI } from "@/lib/os-family";
import { DataTable, type Column } from "@/components/DataTable";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { dash, fmtDateTime, fmtUptime, pct, pctTone } from "@/lib/ui-format";

type Svc = HostDto["services"][number];
type Proc = HostDto["topProcesses"][number];
type Task = HostDto["scheduledTasks"][number];
type Port = HostDto["listeningPorts"][number];

// Task Scheduler result codes 0x41300-0x41306 are statuses (ready / running / not yet run), not failures.
const taskFailed = (code: number | null) => code !== null && code !== 0 && !(code >= 0x41300 && code <= 0x41306);
const rate = (bps: number | null) => (bps === null ? "–" : bps >= 1024 * 1024 ? `${(bps / 1024 / 1024).toFixed(1)} MB/s` : `${(bps / 1024).toFixed(1)} KB/s`);
const toneColor = (t: string) => (t === "critical" ? "var(--critical-text)" : t === "warning" ? "var(--warning-text)" : t === "good" ? "var(--good-text)" : "var(--text-faint)");
const svcTone = (s: Svc) => (s.state === "running" ? "good" : s.state === "failed" ? "critical" : "unknown");

/**
 * "System" tab: what runs on and belongs to the machine itself, on every OS. Windows services / macOS launchd jobs
 * (with a "Monitor this" action that creates the agent-evaluated check), top processes, scheduled tasks / cron, volumes,
 * listening ports and network throughput. systemd / Docker / PM2 stay on their own tabs.
 */
export function HostTab({ serverId, osFamily, host, part = "all" }: { serverId: string; osFamily: OsFamily | null; host: LiveData<HostDto>; part?: "services" | "processes" | "all" }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const data = host.data;
  const kind = data?.services[0]?.kind ?? (osFamily === "windows" ? "windows_service" : osFamily === "macos" ? "launchd_job" : null);
  const emoji = kind === "windows_service" ? OS_FAMILY_EMOJI.windows : kind === "launchd_job" ? OS_FAMILY_EMOJI.macos : "";

  const monitor = async (s: Svc) => {
    setBusy(s.name); setActionError(null);
    try { await api.monitorHostService(serverId, s.kind, s.name); await host.reload(); }
    catch (e) { setActionError(e instanceof Error ? e.message : "Could not create the check."); }
    finally { setBusy(null); }
  };

  const serviceCols: Column<Svc>[] = [
    { key: "name", header: kind === "launchd_job" ? "Job label" : "Service", sortValue: (r) => r.name, render: (r) => <><span className="cell-title">{r.displayName ?? r.name}</span>{r.displayName && <span className="cell-sub mono">{r.name}</span>}</> },
    { key: "state", header: "State", sortValue: (r) => r.state, render: (r) => <span style={{ color: toneColor(svcTone(r)) }}>{r.state.replaceAll("_", " ")}</span> },
    { key: "start", header: kind === "launchd_job" ? "Last exit" : "Start type", sortValue: (r) => (kind === "launchd_job" ? r.lastExit : r.startType), render: (r) => <span className="mono">{kind === "launchd_job" ? dash(r.lastExit) : dash(r.startType)}</span> },
    ...(kind === "launchd_job" ? [{ key: "pid", header: "PID", align: "right" as const, sortValue: (r: Svc) => r.pid, render: (r: Svc) => <span className="mono">{dash(r.pid)}</span> }] : []),
    { key: "mon", header: "Monitoring", render: (r) => r.monitored ? <span className="muted">✔ has a check</span>
      : <Button variant="secondary" size="sm" disabled={busy === r.name} onClick={() => void monitor(r)}>{busy === r.name ? "Adding…" : "Monitor this"}</Button> },
  ];
  const procCols: Column<Proc>[] = [
    { key: "name", header: "Process", sortValue: (r) => r.name, render: (r) => <span className="cell-title mono">{r.name}</span> },
    { key: "pid", header: "PID", align: "right", sortValue: (r) => r.pid, render: (r) => <span className="mono">{r.pid}</span> },
    { key: "cpu", header: "CPU", align: "right", sortValue: (r) => r.cpuPercent, render: (r) => pct(r.cpuPercent, 1) },
    { key: "mem", header: "Memory", align: "right", sortValue: (r) => r.memMb, render: (r) => (r.memMb === null ? "–" : r.memMb >= 1024 ? `${(r.memMb / 1024).toFixed(2)} GB` : `${r.memMb.toFixed(0)} MB`) },
  ];
  const taskCols: Column<Task>[] = [
    { key: "name", header: "Task", sortValue: (r) => r.name, render: (r) => <span className="cell-title mono">{r.name}</span> },
    { key: "kind", header: "Type", render: (r) => (r.kind === "cron" ? "cron" : "Task Scheduler") },
    { key: "state", header: "State", sortValue: (r) => r.state, render: (r) => r.state },
    { key: "last", header: "Last run", sortValue: (r) => r.lastRun, render: (r) => (r.lastRun ? fmtDateTime(r.lastRun) : "–") },
    { key: "result", header: "Last result", sortValue: (r) => (taskFailed(r.lastResult) ? 1 : 0), render: (r) => r.lastResult === null ? "–" : taskFailed(r.lastResult) ? <span style={{ color: "var(--critical-text)" }}>failed (0x{(r.lastResult >>> 0).toString(16).toUpperCase()})</span> : <span className="muted">ok</span> },
    { key: "next", header: "Next run", sortValue: (r) => r.nextRun, render: (r) => (r.nextRun ? fmtDateTime(r.nextRun) : "–") },
  ];
  const portCols: Column<Port>[] = [
    { key: "port", header: "Port", align: "right", sortValue: (r) => r.port, render: (r) => <span className="cell-title mono">{r.port}</span> },
    { key: "addr", header: "Address", render: (r) => <span className="mono">{r.address}</span> },
    { key: "proc", header: "Process", sortValue: (r) => r.processName ?? "", render: (r) => <span className="mono">{dash(r.processName)}{r.pid ? ` (${r.pid})` : ""}</span> },
  ];

  return (
    <div className="stack">
      {actionError && <div className="why-strip" role="alert"><span className="why-label">Could not monitor</span><span>{actionError}</span></div>}
      {part !== "services" && (
      <Card>
        <CardHeader><h2>System</h2></CardHeader>
        <CardContent>
          {!data ? <span className="muted">Loading…</span> : (
            <div className="stack">
              <div className="muted">Uptime {fmtUptime(data.uptimeSec)}{data.bootTime ? ` · booted ${fmtDateTime(data.bootTime)}` : ""}</div>
              {data.volumes.length === 0 ? <div className="muted">No volume usage reported yet (needs agent 0.7.0 or newer).</div> : data.volumes.map((v) => (
                <div key={v.mount} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}><span className="mono">{v.mount}{v.label ? ` (${v.label})` : ""}</span>
                  <span style={{ color: toneColor(pctTone(v.percent)) }}>{pct(v.percent, 1)} of {v.totalGb.toFixed(1)} GB</span></div>
              ))}
              {data.network.length > 0 && data.network.map((n) => (
                <div key={n.name} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}><span className="mono">{n.name}</span><span className="muted">↓ {rate(n.rxBps)} · ↑ {rate(n.txBps)}</span></div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      )}

      {part !== "processes" && kind && (
        <DataTable title={`${emoji} ${kind === "windows_service" ? "Windows services" : "launchd jobs"}${data ? ` (${data.services.length})` : ""}`} rows={data?.services ?? null} error={host.error} onRetry={() => void host.reload()}
          rowKey={(r) => `${r.kind}:${r.name}`} columns={serviceCols} searchText={(r) => `${r.name} ${r.displayName ?? ""}`} searchPlaceholder="Search services…" defaultSort={{ key: "state", dir: "asc" }}
          emptyTitle={kind === "windows_service" ? "No Windows services reported" : "No launchd jobs reported"} emptyBody="The agent has not reported them yet (needs agent 0.7.0 or newer), or PowerShell / launchctl is not available to it." storageKey={`host-services:${serverId}`} />
      )}
      {part !== "services" && <>
      <DataTable title={`Top processes${data ? ` (${data.topProcesses.length})` : ""}`} rows={data?.topProcesses ?? null} error={host.error} onRetry={() => void host.reload()}
        rowKey={(r) => `${r.pid}:${r.name}`} columns={procCols} searchText={(r) => r.name} searchPlaceholder="Search processes…" emptyTitle="No processes reported" emptyBody="Needs agent 0.7.0 or newer." storageKey={`host-procs:${serverId}`} />
      <DataTable title={`Scheduled tasks${data ? ` (${data.scheduledTasks.length})` : ""}`} rows={data?.scheduledTasks ?? null} error={host.error} onRetry={() => void host.reload()}
        rowKey={(r) => `${r.kind}:${r.name}`} columns={taskCols} searchText={(r) => r.name} searchPlaceholder="Search tasks…" defaultSort={{ key: "result", dir: "desc" }} emptyTitle="No scheduled tasks reported" emptyBody="Windows Task Scheduler (non-Microsoft tasks) and the agent user's crontab are listed here." storageKey={`host-tasks:${serverId}`} defaultCollapsed />
      <DataTable title={`Listening TCP ports${data ? ` (${data.listeningPorts.length})` : ""}`} rows={data?.listeningPorts ?? null} error={host.error} onRetry={() => void host.reload()}
        rowKey={(r) => `${r.address}:${r.port}`} columns={portCols} searchText={(r) => `${r.port} ${r.processName ?? ""}`} searchPlaceholder="Search ports…" defaultSort={{ key: "port", dir: "asc" }} emptyTitle="No listening ports reported" emptyBody="Process names appear only for processes the agent's user may inspect." storageKey={`host-ports:${serverId}`} defaultCollapsed />
      </>}
    </div>
  );
}

