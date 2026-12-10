"use client";

import { useMemo, useState } from "react";
import type { DockerDto, MetricPoint, ServerDto, ServiceDto } from "@/lib/api-types";
import { api, type MetricsRange } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { COMPONENT_STATUS, heartbeatAgeLabel, AGENT_STATUS } from "@/lib/status";
import { countComponents } from "@/lib/component-status";
import { COMMAND_COPY, DAEMON_RELOAD_TARGET, MIN_AGENT_FOR_SERVICE_ACTIONS, agentSupportsServiceActions, type CommandType } from "@/lib/agent-commands";
import { RANK, fmtDateTime, fmtUptime, ageFromIso, dash, pct, pctTone, CATEGORY_OPTIONS } from "@/lib/ui-format";
import { DataTable, type Column, type FilterDef, type FilterValues } from "@/components/DataTable";
import { CategoryTag, StatusTag, statusOptions } from "@/components/Badges";
import { MetricCard, SplitCountCard } from "@/components/StatCard";
import { ServerInsights } from "@/components/server/ServerInsights";
import { ServerTrends } from "@/components/server/ServerTrends";
import { Dot, Meter } from "@/components/viz";
import { UptimeStrip } from "@/components/features/f05-uptime-strip/UptimeStrip";
import { LogsModal } from "@/components/LogsModal";
import { RangeToggle } from "@/components/Chart";
import { IconBox, IconTerminal } from "@/components/icons";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { CheckDownFor } from "@/components/features/f03-downfor";
import { SnoozeRowAction } from "@/components/features/f04-snooze";
import { F13_EMPTY } from "@/lib/features/f13-states";
import { ServerSection } from "@/components/server/ServerSection";
import type { ReactNode } from "react";

const RANGES = ["1H", "6H", "24H", "7D", "30D"] as const;
type LogTarget = { targetType: "systemd_service" | "systemd_timer" | "docker_container" | "pm2_process"; target: string; checkId?: string };

const processTarget = (s: ServiceDto) => `${s.owner ?? ""}:${s.name}`;

const scrollToTable = (id: string) => window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);

export function DashboardTab({ server, showDocker = true, showServices = true, servicesExtra, servicesExtraCount = 0, dockerExtra }: { server: ServerDto; showDocker?: boolean; showServices?: boolean; servicesExtra?: ReactNode; servicesExtraCount?: number; dockerExtra?: ReactNode }) {
  const id = server.id;
  const [range, setRange] = useState<MetricsRange>("24H");
  const metrics = useLiveData(() => api.metrics(id, range), `metrics:${id}:${range}`);
  const docker = useLiveData(() => api.docker(id), `docker:${id}`);
  const services = useLiveData(() => api.services(id), `services:${id}`);
  const [dockerFilters, setDockerFilters] = useState<FilterValues>({});
  const [serviceFilters, setServiceFilters] = useState<FilterValues>({});
  const [logs, setLogs] = useState<LogTarget | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [restarting, setRestarting] = useState<string | null>(null);

  const trend = metrics.data?.trend ?? [];
  const series = (k: "cpuPercent" | "memPercent" | "diskPercent") => trend.map((t) => t[k]).filter((v): v is number => v !== null);
  const fallback = (v: number | null): MetricPoint => ({ percent: v, status: v == null ? "unknown" : ({ good: "ok", warning: "warning", critical: "critical", unknown: "unknown" } as const)[pctTone(v)], warningAt: 80, criticalAt: 90 });
  const cur = metrics.data?.current;

  // Only MONITORED containers/services are listed and counted by default. Ones you switched off (or never monitored) stay hidden
  // behind "Show not-monitored" so a stopped, switched-off service never looks like a failure.
  const [showOff, setShowOff] = useState(false);
  const dockerAll = docker.data?.containers ?? null;
  const serviceAll = services.data?.services ?? null;
  const dockerRows = dockerAll ? (showOff ? dockerAll : dockerAll.filter((c) => c.monitored)) : null;
  const serviceRows = serviceAll ? (showOff ? serviceAll : serviceAll.filter((s) => s.monitored)) : null;
  const hiddenOff = (dockerAll?.filter((c) => !c.monitored).length ?? 0) + (serviceAll?.filter((s) => !s.monitored).length ?? 0);
  const offServices = serviceAll?.filter((s) => !s.monitored) ?? [];
  const offFailed = offServices.filter((s) => s.status === "failed").length;
  const offStopped = offServices.filter((s) => s.status === "stopped").length;
  const dockerCounts = dockerRows ? countComponents(dockerRows.map((c) => c.status)) : server.docker;
  const serviceCounts = serviceRows ? countComponents(serviceRows.map((s) => s.status)) : server.services;
  const toggle = (filters: FilterValues, set: (f: FilterValues) => void, which: "running" | "failed") => set({ ...filters, status: filters.status === which ? "all" : which });
  const pressed = (f: FilterValues): "running" | "failed" | null => (f.status === "running" || f.status === "failed" ? f.status : null);
  const [confirmRestartTarget, setConfirmRestartTarget] = useState<{ commandType: CommandType; target: string; label: string } | null>(null);
  const canAct = agentSupportsServiceActions(server.agent.version);
  const needAgent = `Needs monitor agent ${MIN_AGENT_FOR_SERVICE_ACTIONS} or newer (this server runs ${server.agent.version ?? "an unknown version"}).`;

  async function performRestart() {
    if (!confirmRestartTarget) return;
    const { commandType, target, label } = confirmRestartTarget;
    setRestarting(target); setNotice(null);
    try { await api.restart(id, commandType, target); setNotice({ tone: "good", text: `${COMMAND_COPY[commandType].done} for ${label}. The agent picks it up within a few seconds.` }); }
    catch (e) { setNotice({ tone: "critical", text: e instanceof Error ? e.message : "Could not send the command." }); }
    finally { setRestarting(null); }
  }

  const dockerCols: Column<DockerDto>[] = [
    { key: "name", header: "Container", sortValue: (r) => r.name, render: (r) => <><span className="cell-title">{r.name}{r.category === "database" && <> <CategoryTag category={r.category} /></>}</span><span className="cell-sub mono">{dash(r.image)}</span></> },
    { key: "status", header: "Status", sortValue: (r) => RANK.component[r.status], render: (r) => <><StatusTag kind="component" value={r.status} />{r.error && <span className="cell-sub" style={{ color: "var(--critical-text)" }}>{r.error}</span>}<CheckDownFor serverId={id} checkId={r.status === "failed" ? r.checkId : null} className="f03-downfor--block" /><span className="f05-in-status"><UptimeStrip serverId={id} checkId={r.checkId} label={r.name} /></span></> },
    { key: "health", header: "Health", render: (r) => <span>{dash(r.health ?? r.rawStatus)}</span> },
    { key: "cpu", header: "CPU", sortValue: (r) => r.cpuPercent, render: (r) => <span className="inline-meter"><Meter value={r.cpuPercent} thin label="CPU" /><span className="mono">{pct(r.cpuPercent, 1)}</span></span> },
    { key: "mem", header: "Memory", sortValue: (r) => r.memPercent, render: (r) => <span className="inline-meter"><Meter value={r.memPercent} thin label="Memory" /><span className="mono">{pct(r.memPercent, 1)}</span></span> },
    { key: "restarts", header: "Restarts", align: "right", sortValue: (r) => r.restartCount, render: (r) => <span className="mono">{dash(r.restartCount)}</span> },
    { key: "uptime", header: "Uptime", render: (r) => <span className="mono">{dash(r.uptime)}</span> },
    { key: "f05-uptime", header: "24h uptime", render: (r) => <UptimeStrip serverId={id} checkId={r.checkId} label={r.name} /> },
    { key: "updated", header: "Updated", sortValue: (r) => r.updatedAt, render: (r) => <span className="mono" title={fmtDateTime(r.updatedAt)}>{ageFromIso(r.updatedAt)}</span> },
    { key: "actions", header: "Actions", align: "right", render: (r) => (
      <span className="cell-actions">
        <SnoozeRowAction checkId={r.checkId} failing={r.status === "failed"} row={r} onChanged={() => void docker.reload()} />
        <Button variant="secondary" size="sm" onClick={() => setLogs({ targetType: "docker_container", target: r.name, checkId: r.checkId ?? undefined })}>Logs</Button>
        <Button variant="secondary" size="sm" disabled={restarting === r.name} onClick={() => setConfirmRestartTarget({ commandType: "restart_container", target: r.name, label: r.name })}>{restarting === r.name ? "Requesting…" : "Restart"}</Button>
      </span>
    ) },
  ];
  const dockerFilterDefs: FilterDef<DockerDto>[] = [
    { type: "select", key: "status", label: "Status", options: statusOptions("component"), match: (r, v) => r.status === v },
    { type: "select", key: "category", label: "Category", options: CATEGORY_OPTIONS.filter((o) => o.value === "docker" || o.value === "database"), match: (r, v) => r.category === v },
  ];

  const serviceCols: Column<ServiceDto>[] = [
    { key: "name", header: "Name", sortValue: (r) => r.name, render: (r) => <><span className="cell-title mono">{r.name}{!r.monitored && <span className="muted" style={{ marginLeft: 8, fontSize: 11, fontFamily: "inherit" }}>not monitored</span>}</span>{r.owner && <span className="cell-sub">user {r.owner}</span>}</> },
    { key: "kind", header: "Kind", sortValue: (r) => r.kind, render: (r) => <span style={{ textTransform: "capitalize" }}>{r.kind}</span> },
    { key: "cat", header: "Category", sortValue: (r) => r.category, render: (r) => <CategoryTag category={r.category} /> },
    { key: "status", header: "Status", sortValue: (r) => RANK.component[r.status], render: (r) => <><StatusTag kind="component" value={r.status} />{r.error && <span className="cell-sub" style={{ color: "var(--critical-text)" }}>{r.error}</span>}<CheckDownFor serverId={id} checkId={r.status === "failed" ? r.checkId : null} className="f03-downfor--block" /><span className="f05-in-status"><UptimeStrip serverId={id} checkId={r.checkId} label={r.name} /></span></> },
    { key: "state", header: "State", render: (r) => <span className="muted">{dash(r.rawState)}{r.enabledState ? ` · ${r.enabledState}` : ""}</span> },
    { key: "restarts", header: "Restarts", align: "right", sortValue: (r) => r.restartCount, render: (r) => <span className="mono">{dash(r.restartCount)}</span> },
    { key: "uptime", header: "Uptime", render: (r) => <span className="mono">{dash(r.uptime)}</span> },
    { key: "f05-uptime", header: "24h uptime", render: (r) => <UptimeStrip serverId={id} checkId={r.checkId} label={r.name} /> },
    { key: "updated", header: "Updated", sortValue: (r) => r.updatedAt, render: (r) => <span className="mono" title={fmtDateTime(r.updatedAt)}>{ageFromIso(r.updatedAt)}</span> },
    { key: "actions", header: "Actions", align: "right", render: (r) => {
      const target = r.kind === "process" ? processTarget(r) : r.name;
      const key = `${r.kind}:${target}`;
      return (
        <span className="cell-actions">
          <SnoozeRowAction checkId={r.checkId} failing={r.status === "failed"} row={r} onChanged={() => void services.reload()} />
          <Button variant="secondary" size="sm" onClick={() => setLogs({ targetType: r.kind === "process" ? "pm2_process" : r.kind === "timer" ? "systemd_timer" : "systemd_service", target, checkId: r.checkId ?? undefined })}>Logs</Button>
          {r.kind !== "process" && r.status === "failed" && (
            <Button variant="secondary" size="sm" disabled={!canAct || restarting === target} title={canAct ? "Clear the failed state (systemctl reset-failed)" : needAgent} onClick={() => setConfirmRestartTarget({ commandType: "reset_failed_service", target, label: r.name })}>Reset failed</Button>
          )}
          {r.kind !== "process" && (r.status === "running"
            ? <Button variant="secondary" size="sm" disabled={!canAct || restarting === target} title={canAct ? "Stop this service" : needAgent} onClick={() => setConfirmRestartTarget({ commandType: "stop_service", target, label: r.name })}>Stop</Button>
            : <Button variant="secondary" size="sm" disabled={!canAct || restarting === target} title={canAct ? "Start this service" : needAgent} onClick={() => setConfirmRestartTarget({ commandType: "start_service", target, label: r.name })}>Start</Button>)}
          <Button variant="secondary" size="sm" disabled={restarting === key} onClick={() => setConfirmRestartTarget({ commandType: r.kind === "process" ? "restart_pm2" : "restart_service", target, label: r.name })}>{restarting === key ? "Requesting…" : "Restart"}</Button>
        </span>
      );
    } },
  ];
  const kinds = useMemo(() => Array.from(new Set((services.data?.services ?? []).map((s) => s.kind))).map((k) => ({ value: k, label: k.charAt(0).toUpperCase() + k.slice(1) })), [services.data]);
  const serviceFilterDefs: FilterDef<ServiceDto>[] = [
    { type: "select", key: "status", label: "Status", options: statusOptions("component"), match: (r, v) => r.status === v },
    { type: "select", key: "category", label: "Category", options: CATEGORY_OPTIONS.filter((o) => o.value !== "docker"), match: (r, v) => r.category === v },
    { type: "select", key: "kind", label: "Kind", options: kinds, match: (r, v) => r.kind === v },
  ];

  return (
    <div className="stack">
      <ServerSection id="trends" title="Resource trends" count={null}>
      <div className="section-head">
        <span className="muted" style={{ fontSize: 12 }}>Range</span>
        <RangeToggle value={range} onChange={(v) => setRange(v as MetricsRange)} options={RANGES} />
      </div>
      {metrics.error && !metrics.data && <div className="banner banner-warning" role="status">Resource trends unavailable: {metrics.error}</div>}
      <div className="mgrid">
        <MetricCard label="CPU" point={cur?.cpu ?? fallback(server.cpuPercent)} trend={series("cpuPercent")} />
        <MetricCard label="Memory" point={cur?.memory ?? fallback(server.memPercent)} trend={series("memPercent")} />
        <MetricCard label="Disk" point={cur?.disk ?? fallback(server.diskPercent)} trend={series("diskPercent")} />
        <div className={`mcard tone-${AGENT_STATUS[server.agentStatus].tone}`}>
          <div className="mcard-head"><span className="mcard-label">Last heartbeat</span><span className={`mcard-level status-${AGENT_STATUS[server.agentStatus].tone}`}><Dot tone={AGENT_STATUS[server.agentStatus].tone} />{AGENT_STATUS[server.agentStatus].label}</span></div>
          <div className="mcard-value"><span key={String(server.heartbeatAgeSec)} className={`bump tabular tone-${AGENT_STATUS[server.agentStatus].tone === "unknown" ? "none" : AGENT_STATUS[server.agentStatus].tone}`}>{heartbeatAgeLabel(server.heartbeatAgeSec)}</span></div>
          <div className="mcard-meter"><Meter value={server.heartbeatAgeSec == null ? null : Math.min(100, (server.heartbeatAgeSec / 600) * 100)} warn={15} crit={100} label="Heartbeat age against the 10 minute offline limit" /></div>
          <div className="mcard-foot">{fmtDateTime(server.lastHeartbeat)}</div>
        </div>
        {showDocker && <SplitCountCard label="Docker" running={dockerCounts.running} failed={dockerCounts.failed} active={pressed(dockerFilters)} onToggle={(w) => toggle(dockerFilters, setDockerFilters, w)} sub={`${dockerCounts.total} containers${dockerCounts.stopped ? ` · ${dockerCounts.stopped} ${COMPONENT_STATUS.stopped.label.toLowerCase()}` : ""}`} />}
        {showServices && <SplitCountCard label="Services" running={serviceCounts.running} failed={serviceCounts.failed} active={pressed(serviceFilters)} onToggle={(w) => toggle(serviceFilters, setServiceFilters, w)} sub={`${serviceCounts.total} services, processes & databases`} />}
      </div>

      <ServerTrends serverId={id} />

      <ServerInsights docker={dockerCounts} services={serviceCounts} rangeLabel={range}
        onPickDocker={(st) => { setDockerFilters({ ...dockerFilters, status: st }); scrollToTable("docker"); }}
        onPickServices={(st) => { setServiceFilters({ ...serviceFilters, status: st }); scrollToTable("services"); }} series={[
        { label: "CPU", values: series("cpuPercent"), warn: cur?.cpu?.warningAt ?? 80, crit: cur?.cpu?.criticalAt ?? 90 },
        { label: "Memory", values: series("memPercent"), warn: cur?.memory?.warningAt ?? 80, crit: cur?.memory?.criticalAt ?? 90 },
        { label: "Disk", forecast: true, values: series("diskPercent"), warn: cur?.disk?.warningAt ?? 80, crit: cur?.disk?.criticalAt ?? 90 },
      ]} />
      </ServerSection>


      {notice && <div className={`banner banner-${notice.tone}`} role="status" style={{ marginBottom: 0 }}>{notice.text}<Button variant="ghost" size="sm" style={{ marginLeft: "auto" }} onClick={() => setNotice(null)}>Dismiss</Button></div>}

      {showServices && (
        <ServerSection id="services" title="Services" count={serviceCounts.total + servicesExtraCount} hint={serviceCounts.failed > 0 ? `${serviceCounts.failed} failed` : undefined}>
      <div className="svc-toolbar" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 10, flexWrap: "wrap" }}>
        <span className="muted" style={{ fontSize: 13 }}>{canAct ? `systemd on ${server.name}` : needAgent}</span>
        {hiddenOff > 0 && (
          <Button variant={showOff ? "primary" : "secondary"} size="sm" aria-pressed={showOff} onClick={() => setShowOff((v) => !v)}
            title="Services and containers you switched off (or never monitored). Show them to start, stop or reset them.">
            {showOff ? "Hide" : "Show"} not-monitored ({hiddenOff}{offFailed > 0 ? ` · ${offFailed} failed` : ""}{offStopped > 0 ? ` · ${offStopped} stopped` : ""})
          </Button>
        )}
        <Button variant="secondary" size="sm" disabled={!canAct || restarting === DAEMON_RELOAD_TARGET} title={canAct ? "Re-read all systemd unit files on this server (does not restart anything)" : needAgent}
          onClick={() => setConfirmRestartTarget({ commandType: "daemon_reload", target: DAEMON_RELOAD_TARGET, label: "systemd" })}>
          {restarting === DAEMON_RELOAD_TARGET ? "Requesting…" : "Reload systemd (daemon-reload)"}
        </Button>
      </div>
      <div id="srv-services-anchor" />
      <DataTable title="Services, processes & databases" rows={serviceRows} error={services.error} onRetry={() => void services.reload()} rowKey={(r) => `${r.kind}:${r.owner ?? ""}:${r.name}`} columns={serviceCols} filters={serviceFilterDefs}
        filterValues={serviceFilters} onFilterValuesChange={setServiceFilters} searchText={(r) => `${r.name} ${r.owner ?? ""}`} searchPlaceholder="Search services…"
        defaultSort={{ key: "status", dir: "asc" }} rowClassName={(r) => (r.status === "failed" ? "dt-row-bad" : undefined)}
        emptyIcon={<IconTerminal className="icon-svg" />} {...F13_EMPTY.services} storageKey="srv-services" />

          {servicesExtra}
        </ServerSection>
      )}

      {showDocker && (
        <ServerSection id="docker" title="Docker" count={dockerCounts.total} hint={dockerCounts.failed > 0 ? `${dockerCounts.failed} failed` : undefined}>
      <div id="srv-docker-anchor" />
      <DataTable title="Docker containers" rows={dockerRows} error={docker.error} onRetry={() => void docker.reload()} rowKey={(r) => r.name} columns={dockerCols} filters={dockerFilterDefs}
        filterValues={dockerFilters} onFilterValuesChange={setDockerFilters} searchText={(r) => `${r.name} ${r.image ?? ""}`} searchPlaceholder="Search containers…"
        defaultSort={{ key: "status", dir: "asc" }} rowClassName={(r) => (r.status === "failed" ? "dt-row-bad" : undefined)}
        emptyIcon={<IconBox className="icon-svg" />} {...F13_EMPTY.containers} storageKey={`srv-docker`} />
          {dockerExtra}
        </ServerSection>
      )}
      {logs && <LogsModal serverId={id} targetType={logs.targetType} target={logs.target} checkId={logs.checkId} onClose={() => setLogs(null)} />}

      <ConfirmDialog
        open={Boolean(confirmRestartTarget)}
        title={confirmRestartTarget ? COMMAND_COPY[confirmRestartTarget.commandType].title : "Confirm"}
        description={<span>{confirmRestartTarget ? COMMAND_COPY[confirmRestartTarget.commandType].describe(confirmRestartTarget.label, server.name) : ""}</span>}
        confirmLabel={confirmRestartTarget ? COMMAND_COPY[confirmRestartTarget.commandType].verb : "Confirm"}
        confirmVariant={confirmRestartTarget && COMMAND_COPY[confirmRestartTarget.commandType].danger ? "danger" : "primary"}
        onConfirm={performRestart}
        onClose={() => setConfirmRestartTarget(null)}
      />
    </div>
  );
}

export function AgentInfoCard({ server }: { server: ServerDto }) {
  const a = server.agent;
  const items: Array<[string, React.ReactNode]> = [
    ["Agent", <StatusTag key="s" kind="agent" value={server.agentStatus} />],
    ["Version", dash(a.version)], ["Hostname", dash(a.hostname)], ["Last heartbeat", `${fmtDateTime(server.lastHeartbeat)} (${heartbeatAgeLabel(server.heartbeatAgeSec)})`],
    ["IP", dash(a.ip)], ["OS", dash(a.os)], ["Agent uptime", fmtUptime(a.uptimeSec)],
  ];
  return (
    <section className="facts" aria-label="Agent information">
      {items.map(([k, v]) => <div className="fact" key={k}><span className="k">{k}</span><span className="v">{v}</span></div>)}
      {a.lastError && <div className="banner banner-warning" style={{ flexBasis: "100%", margin: "4px 0 0" }}>Last collection error{a.lastErrorAt ? ` (${fmtDateTime(a.lastErrorAt)})` : ""}: {a.lastError}</div>}
    </section>
  );
}
