"use client";

import Link from "next/link";
import { use } from "react";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { useTabParam } from "@/lib/useTabParam";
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
import { TimelinePanel } from "@/components/features/f06-timeline/TimelinePanel";
import { ServerActionsMenu } from "@/components/features/f07-actions";
import { IconChevronLeft } from "@/components/icons";
import { AgentNotInstalled, ApiErrorState } from "@/components/features/f13-states";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";

const TABS = ["dashboard", "checks", "system", "docker", "configuration"] as const;

export default function ServerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [tab, setTab] = useTabParam(TABS, "dashboard");
  const { data: server, error, loading, reload, mode, lastUpdated, refreshing } = useLiveData(() => api.server(id), `server:${id}`);

  const back = <Link href="/servers" className="back-link"><IconChevronLeft className="icon-svg" />Servers</Link>;
  if (!server) {
    return (
      <div className="page">{back}
        {loading ? <Card style={{ padding: 24 }} aria-busy="true"><Skeleton style={{ height: 24, width: 260, marginBottom: 12 }} /><Skeleton style={{ height: 14, width: 420 }} /></Card>
          : <ApiErrorState error={error ?? "Server not found."} fallback={error ? "Couldn't load this server." : "Server not found."} onRetry={() => reload()} action={{ label: "All servers", href: "/servers", variant: "ghost" }} />}
      </div>
    );
  }

  const tone = server.healthStatus === "unhealthy" ? "critical" : server.healthStatus === "healthy" ? "good" : "unknown";
  return (
    <div className="page fade-in">
      {back}
      <header className={`srv-header tone-bg-${tone}`}>
        <div className="srv-header-main">
          <span className={`srv-orb orb-${tone}`} aria-hidden="true"><span className={`health-dot ${server.healthStatus}`} /></span>
          <div className="min-0">
            <h1 className="srv-title">{server.name}</h1>
            <div className="srv-tags">
              <HostingTag value={server.environment} /><OsBadge value={server.osFamily} /><HealthIndicator server={server} /><StatusTag kind="agent" value={server.agentStatus} /><NotificationsPausedBadge schedule={server.notificationSchedule} />
              {server.tags.filter((t) => t !== "demo-seed").slice(0, 4).map((t) => <Badge key={t} variant="tag">{t}</Badge>)}
              <span className="srv-host mono">{server.hostLabel}{server.awsInstanceId ? ` · ${server.awsInstanceId}` : ""}{server.awsRegion ? ` · ${server.awsRegion}` : ""}</span>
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
      <AgentInfoCard server={server} />
      <AgentNotInstalled server={server} />

      <TabBar label="Server sections" active={tab} onChange={(t) => setTab(t as (typeof TABS)[number])} tabs={[
        { id: "dashboard", label: "Server Dashboard" },
        { id: "checks", label: "Checks", count: server.checks.total },
        { id: "system", label: server.osFamily === "windows" ? "🪟 System" : server.osFamily === "macos" ? "🍎 System" : "System" },
        { id: "docker", label: "🐳 Docker" },
        { id: "configuration", label: "Configuration" },
      ]} />

      {tab === "dashboard" && <DashboardTab server={server} />}
      {tab === "dashboard" && <TimelinePanel serverId={id} />}
      {tab === "checks" && <ChecksTab serverId={id} />}
      {tab === "system" && <HostTab serverId={id} osFamily={server.osFamily} />}
      {tab === "docker" && <DockerInventoryTab serverId={id} />}
      {tab === "configuration" && <ConfigTab server={server} onChanged={() => void reload()} />}
    </div>
  );
}
