"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { useTabParam } from "@/lib/useTabParam";
import { heartbeatAgeLabel } from "@/lib/status";
import { fmtUptime } from "@/lib/ui-format";
import { HealthIndicator } from "@/components/HealthIndicator";
import { HostingTag, StatusTag } from "@/components/Badges";
import { OsBadge } from "@/components/OsBadge";
import { NotificationsPausedBadge } from "@/components/NotificationsPausedBadge";
import { LiveIndicator } from "@/components/LiveIndicator";
import { TabBar } from "@/components/TabBar";
import { AgentInfoCard, DashboardTab } from "@/components/server/DashboardTab";
import { ChecksTab } from "@/components/server/ChecksTab";
import { ConfigTab } from "@/components/server/ConfigTab";
import { HostTab } from "@/components/server/HostTab";
import { DockerInventoryTab } from "@/components/server/DockerInventoryTab";
import { SectionNav, ServerSection, type SectionNavItem } from "@/components/server/ServerSection";
import { ServerIncidents, useServerIncidents } from "@/components/server/ServerIncidents";
import { TimelinePanel } from "@/components/features/f06-timeline/TimelinePanel";
import { ServerActionsMenu } from "@/components/features/f07-actions";
import { IconChevronLeft } from "@/components/icons";
import { AgentNotInstalled, ApiErrorState } from "@/components/features/f13-states";
import { agentNeverReported } from "@/lib/features/f13-states";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";

const TABS = ["overview", "logs", "configuration"] as const;

/** "updated 12s ago", re-rendered every second. */
function UpdatedAgo({ at }: { at: Date | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(t); }, []);
  if (!at) return <span className="muted">not updated yet</span>;
  const s = Math.max(0, Math.round((now - at.getTime()) / 1000));
  return <span className="muted tabular" aria-live="off">updated {s < 60 ? `${s}s` : `${Math.round(s / 60)}m`} ago</span>;
}

function OverviewSkeleton() {
  return (
    <div className="stack" aria-busy="true" aria-label="Loading server sections">
      {[0, 1, 2].map((i) => <Card key={i} style={{ padding: 20 }}><Skeleton style={{ height: 18, width: 180, marginBottom: 14 }} /><Skeleton style={{ height: 90, width: "100%" }} /></Card>)}
    </div>
  );
}

export default function ServerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [tab, setTab] = useTabParam(TABS, "overview");
  const { data: server, error, loading, reload, mode, lastUpdated, refreshing } = useLiveData(() => api.server(id), `server:${id}`);
  const host = useLiveData(() => api.host(id), `host:${id}`);
  const incidents = useServerIncidents(id);

  const back = <Link href="/servers" className="back-link"><IconChevronLeft className="icon-svg" />Servers</Link>;
  if (!server) {
    return (
      <div className="page">{back}
        {loading ? <div className="stack" aria-busy="true"><Card style={{ padding: 24 }}><Skeleton style={{ height: 24, width: 260, marginBottom: 12 }} /><Skeleton style={{ height: 14, width: 420 }} /></Card><OverviewSkeleton /></div>
          : <ApiErrorState error={error ?? "Server not found."} fallback={error ? "Couldn't load this server." : "Server not found."} onRetry={() => reload()} action={{ label: "All servers", href: "/servers", variant: "ghost" }} />}
      </div>
    );
  }

  const fam: string = server.osFamily ?? "";
  const isNetwork = fam === "network";
  const isGoAgent = fam === "bsd" || fam === "unix" || fam === "embedded";
  const empty = !isNetwork && agentNeverReported(server);
  const hostData = host.data;
  const hostKind = hostData?.services[0]?.kind ?? (fam === "windows" ? "windows_service" : fam === "macos" ? "launchd_job" : null);
  const showDocker = !isGoAgent && !isNetwork;
  const showServices = !isGoAgent && !isNetwork;
  const openIncidents = incidents.data?.filter((i) => i.status !== "resolved").length;

  const nav: SectionNavItem[] = isNetwork
    ? [{ id: "checks", label: "Network checks", count: server.checks.total }, { id: "incidents", label: "Incidents", count: incidents.data?.length ?? null }]
    : [
        { id: "trends", label: "Resource trends" },
        ...(showServices ? [{ id: "services", label: "Services", count: server.services.total + (hostKind ? hostData?.services.length ?? 0 : 0) }] : []),
        ...(showDocker ? [{ id: "docker", label: "Docker", count: server.docker.total }] : []),
        { id: "processes", label: "Processes & ports", count: hostData ? hostData.topProcesses.length + hostData.listeningPorts.length : null },
        { id: "incidents", label: "Incidents", count: incidents.data?.length ?? null },
        { id: "checks", label: "Checks", count: server.checks.total },
      ];

  const tone = server.healthStatus === "unhealthy" ? "critical" : server.healthStatus === "healthy" ? "good" : "unknown";
  return (
    <div className="page fade-in">
      {back}
      <header className={`srv-header tone-bg-${tone}`} style={{ background: "var(--bg)", flexWrap: "wrap", padding: "8px 0", position: "sticky", top: "var(--topbar-h, 0px)", zIndex: 20 }}>
        <div className="srv-header-main">
          <span className={`srv-orb orb-${tone}`} aria-hidden="true"><span className={`health-dot ${server.healthStatus}`} /></span>
          <div className="min-0">
            <h1 className="srv-title">{server.name}</h1>
            <div className="srv-tags">
              <OsBadge value={server.osFamily} /><HealthIndicator server={server} /><StatusTag kind="agent" value={server.agentStatus} /><HostingTag value={server.environment} /><NotificationsPausedBadge schedule={server.notificationSchedule} />
              {server.tags.slice(0, 4).map((t) => <Badge key={t} variant="tag">{t}</Badge>)}
              <span className="srv-host mono">{server.hostLabel}{server.awsInstanceId ? ` · ${server.awsInstanceId}` : ""}{server.awsRegion ? ` · ${server.awsRegion}` : ""}</span>
            </div>
            <div className="muted" style={{ display: "flex", flexWrap: "wrap", fontSize: 12, gap: "2px 14px", marginTop: 4 }}>
              <span>Uptime {fmtUptime(server.agent.uptimeSec)}</span>
              <span>Agent {server.agent.version ? `v${server.agent.version.replace(/^v/, "")}` : "version unknown"}</span>
              <span>Last heartbeat {heartbeatAgeLabel(server.heartbeatAgeSec)}</span>
              <UpdatedAgo at={lastUpdated} />
            </div>
          </div>
        </div>
        <div className="page-actions"><LiveIndicator mode={mode} lastUpdated={lastUpdated} error={error} refreshing={refreshing} onRefresh={() => void reload()} /><ServerActionsMenu server={server} onChanged={() => void reload()} /></div>
      </header>
      {server.healthStatus === "unhealthy" && server.healthReasons.length > 0 && (
        <div className="why-strip" role="status">
          <span className="why-label">Why unhealthy</span>
          <ul>{server.healthReasons.slice(0, 3).map((r, i) => <li key={i}>{r}</li>)}</ul>
          {server.healthReasons.length > 3 && <span className="muted">+{server.healthReasons.length - 3} more</span>}
        </div>
      )}
      {error && <div className="banner banner-warning" role="status">Could not refresh this server: {error}. Showing the last data received.</div>}

      <TabBar label="Server views" active={tab} onChange={(t) => setTab(t as (typeof TABS)[number])} tabs={[
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs" },
        { id: "configuration", label: "Configuration" },
      ]} />

      {tab === "overview" && (
        <div className="stack">
          {!isNetwork && <AgentNotInstalled server={server} onReported={() => { void reload(); void host.reload(); }} />}
          {!empty && <SectionNav items={nav} />}
          {!empty && !isNetwork && <AgentInfoCard server={server} />}
          {empty ? (
            <p className="muted" role="status">Resource trends, services, Docker, processes and ports appear here after the first heartbeat.</p>
          ) : isNetwork ? (
            <>
              <p className="muted" style={{ margin: 0 }}>This is an agentless network device. It is monitored with ping and SNMP checks run from the monitor, so there are no agent sections.</p>
              <ServerSection id="checks" title="Network checks" count={server.checks.total}>
                <ChecksTab serverId={id} />
                {server.checks.total === 0 && <p className="muted" role="status">No checks yet. Add a ping or SNMP check from the Configuration tab to start monitoring this device.</p>}
                {server.checks.total > 0 && <p className="muted">Need another? Add a ping or SNMP check from the Configuration tab.</p>}
              </ServerSection>
              <ServerSection id="incidents" title="Recent incidents" count={incidents.data?.length ?? null} hint={openIncidents ? `${openIncidents} open` : undefined}>
                <ServerIncidents live={incidents} />
              </ServerSection>
            </>
          ) : (
            <>
              {isGoAgent && <p className="muted" role="note" style={{ margin: 0 }}>Services and Docker are hidden: the lightweight agent on {fam === "embedded" ? "embedded" : fam === "bsd" ? "BSD" : "Unix"} systems reports processes and ports only, not systemd, Windows or Docker inventory.</p>}
              <DashboardTab server={server} showDocker={showDocker} showServices={showServices}
                servicesExtraCount={hostKind ? hostData?.services.length ?? 0 : 0}
                servicesExtra={hostKind ? <HostTab serverId={id} osFamily={server.osFamily} host={host} part="services" /> : undefined}
                dockerExtra={<DockerInventoryTab serverId={id} skipContainers />} />
              <ServerSection id="processes" title="Processes & listening ports" count={hostData ? hostData.topProcesses.length + hostData.listeningPorts.length : null}>
                <HostTab serverId={id} osFamily={server.osFamily} host={host} part="processes" />
              </ServerSection>
              <ServerSection id="incidents" title="Recent incidents" count={incidents.data?.length ?? null} hint={openIncidents ? `${openIncidents} open` : undefined}>
                <ServerIncidents live={incidents} />
              </ServerSection>
              <ServerSection id="checks" title="Checks" count={server.checks.total} defaultOpen={false}>
                <ChecksTab serverId={id} />
              </ServerSection>
            </>
          )}
        </div>
      )}
      {tab === "logs" && (
        <div className="stack">
          <p className="muted" style={{ margin: 0 }}>Activity log for this server. Per-service and per-container logs open from the Logs button on each row in Overview.</p>
          <TimelinePanel serverId={id} />
        </div>
      )}
      {tab === "configuration" && <ConfigTab server={server} onChanged={() => void reload()} />}
    </div>
  );
}
