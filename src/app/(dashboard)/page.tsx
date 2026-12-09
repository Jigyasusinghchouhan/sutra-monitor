"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { IncidentDto, ServerDto, StatusEventDto } from "@/lib/api-types";
import { api, legacyGet, type UptimeOverview } from "@/lib/api-client";
import { ResourceHotspots } from "@/components/server/ResourceHotspots";
import { useLiveData } from "@/lib/useLiveData";
import { useActivity } from "@/lib/useActivity";
import { AGENT_STATUS, HEALTH_STATUS, heartbeatAgeLabel, type Tone } from "@/lib/status";
import { PIPELINE_LEVEL, ageFromIso, CATEGORY_LABEL, fmtDateTime } from "@/lib/ui-format";
import { EVENT_META, dayBuckets, dayBucketsBySeverity, meanSeries } from "@/lib/ui-activity";
import { CheckDownFor, DownFor } from "@/components/features/f03-downfor";
import { FleetMood } from "@/components/FleetMood";
import { WebsiteCeleryStatus } from "@/components/WebsiteCeleryStatus";
import { isCeleryDown, loadCelery } from "@/lib/celery-client";
import { useNow } from "@/components/features/f08-tv/useTvClock";
import { HealthPopover } from "@/components/HealthIndicator";
import { HostingTag, StatusTag } from "@/components/Badges";
import { LiveIndicator } from "@/components/LiveIndicator";
import { Dot, Meter, SegBar, Spark, StackedBars, TONE_VAR } from "@/components/viz";
import { EmptyState, Panel } from "@/components/ui";
import { IconAlertTriangle, IconCheckCircle, IconInbox, IconWifiOff } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ProblemsByServer } from "@/components/features/f02-grouped/ProblemsByServer";
import { SummaryStrip, SummaryStripSkeleton, type SummaryStripItem } from "@/components/SummaryStrip";
import { OnCallTriageCard } from "@/components/dashboard/OnCallTriageCard";
import { FleetWorkloadCard } from "@/components/dashboard/FleetWorkloadCard";
import { ServiceLatencyCard } from "@/components/dashboard/ServiceLatencyCard";
import { MttrReliabilityCard } from "@/components/dashboard/MttrReliabilityCard";
import { FleetSaturationCard } from "@/components/dashboard/FleetSaturationCard";
import { SyntheticLatencyRadarCard } from "@/components/dashboard/SyntheticLatencyRadarCard";
import { ChangeIntelligenceCard } from "@/components/dashboard/ChangeIntelligenceCard";
import { WorkerPipelineCard } from "@/components/dashboard/WorkerPipelineCard";

type Failing = ServerDto["failing"][number] & { serverId: string; serverName: string };

function HeroHeadline({ total, unhealthy, unknown, loading }: { total: number; unhealthy: number; unknown: number; loading: boolean }) {
  if (loading) return <><Skeleton style={{ height: 34, width: "70%" }} /><Skeleton style={{ height: 14, width: "50%", marginTop: 12 }} /></>;
  if (total === 0) return <h2 className="hero-title">No servers monitored yet</h2>;
  if (unhealthy > 0) return <h2 className="hero-title"><span className="tone-critical">{unhealthy} of {total}</span> {total === 1 ? "server needs" : "servers need"} attention</h2>;
  if (unknown > 0) return <h2 className="hero-title">All reporting servers are <span className="tone-good">healthy</span></h2>;
  return <h2 className="hero-title">All {total} {total === 1 ? "server is" : "servers are"} <span className="tone-good">healthy</span></h2>;
}

function ActivityItem({ e, fresh }: { e: StatusEventDto; fresh: boolean }) {
  const meta = EVENT_META[e.type] ?? { label: e.type, tone: "unknown" as Tone };
  const href = e.serverId ? `/servers/${e.serverId}` : undefined;
  const body = (
    <>
      <span className="feed-rail"><span className="feed-dot" style={{ background: TONE_VAR[meta.tone] }} /></span>
      <span className="feed-text">
        <span className="feed-line"><strong>{meta.label}</strong>{e.subject && <span className="feed-subject"> {e.subject}</span>}</span>
        <span className="feed-meta">{[e.serverName, e.detail].filter(Boolean).join(" · ")}</span>
      </span>
      <time className="feed-time mono" dateTime={e.at} title={fmtDateTime(e.at)}>{ageFromIso(e.at)}</time>
    </>
  );
  return href ? <Link href={href} className={`feed-item ${fresh ? "is-new" : ""}`}>{body}</Link> : <div className={`feed-item ${fresh ? "is-new" : ""}`}>{body}</div>;
}

export default function DashboardPage() {
  const summary = useLiveData(() => api.dashboardSummary(), "summary");
  const servers = useLiveData(() => api.servers(), "servers");
  const incidents = useLiveData(() => api.incidents(), "incidents");
  const websites = useLiveData(() => api.websitesSummary(), "websites-summary");
  const celery = useLiveData(loadCelery, "celery-status");
  const clock = useNow(30_000);
  const uptime = useLiveData(() => legacyGet<UptimeOverview>("/uptime"), "uptime", false);
  const activity = useActivity(24);

  const s = summary.data;
  const rows = servers.data;
  const seenEvents = useRef<Set<number> | null>(null);
  const [freshIds, setFreshIds] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    if (!activity.data) return;
    const ids = new Set(activity.data.map((e) => e.id));
    if (seenEvents.current) {
      setFreshIds(new Set([...ids].filter((id) => !seenEvents.current!.has(id))));
    }
    seenEvents.current = ids;
  }, [activity.data]);

  const sorted = useMemo(() => (rows ? [...rows].sort((a, b) => ({ unhealthy: 0, unknown: 1, healthy: 2 }[a.healthStatus] - { unhealthy: 0, unknown: 1, healthy: 2 }[b.healthStatus]) || a.name.localeCompare(b.name)) : null), [rows]);
  const unhealthy = useMemo(() => rows?.filter((x) => x.healthStatus === "unhealthy") ?? [], [rows]);
  const failing = useMemo<Failing[]>(() => rows?.flatMap((x) => x.failing.map((f) => ({ ...f, serverId: x.id, serverName: x.name }))) ?? [], [rows]);
  const sevRank = { critical: 0, warning: 1, info: 2 } as const;
  const incidentList = useMemo(() => {
    if (!incidents.data) return null;
    return [...incidents.data].sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || (a.status === "open" ? sevRank[a.severity] - sevRank[b.severity] : 0) || b.createdAt.localeCompare(a.createdAt)).slice(0, 8);
  }, [incidents.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const openCount = incidents.data?.filter((i) => i.status === "open").length ?? 0;
  const created14 = useMemo(() => dayBuckets((incidents.data ?? []).map((i) => i.createdAt), 14), [incidents.data]);
  const created14BySeverity = useMemo(() => dayBucketsBySeverity(incidents.data ?? [], 14), [incidents.data]);
  const uptimeSeries = useMemo(() => meanSeries((uptime.data?.checks ?? []).map((c) => c.history)), [uptime.data]);
  const pressure = useMemo(() => (rows ?? []).filter((r) => r.cpuPercent != null || r.memPercent != null || r.diskPercent != null).sort((a, b) => Math.max(b.cpuPercent ?? 0, b.memPercent ?? 0, b.diskPercent ?? 0) - Math.max(a.cpuPercent ?? 0, a.memPercent ?? 0, a.diskPercent ?? 0)).slice(0, 6), [rows]);
  const hbRows = useMemo(() => (rows ?? []).filter((r) => r.agentStatus !== "pending").sort((a, b) => (b.heartbeatAgeSec ?? 0) - (a.heartbeatAgeSec ?? 0)).slice(0, 6), [rows]);

  const pipelineLevel = s ? PIPELINE_LEVEL[s.pipeline.status] : null;
  const total = s?.servers.total ?? rows?.length ?? 0;
  const heroTone: Tone = !s ? "unknown" : s.servers.unhealthy > 0 ? "critical" : s.servers.unknown > 0 || s.pipeline.status !== "ok" ? "warning" : "good";
  const dense = (sorted?.length ?? 0) > 18;

  const summaryItems = useMemo<SummaryStripItem[]>(() => {
    if (!s) return [];
    return [
      {
        id: "unhealthy",
        label: "unhealthy",
        value: s.servers.unhealthy,
        unit: `/ ${s.servers.total}`,
        tone: s.servers.unhealthy > 0 ? "critical" : "good",
        trend: s.trends?.unhealthy,
        href: "/servers?health=unhealthy",
        title: "View unhealthy servers",
        sub: s.servers.unhealthy > 0 ? `${s.servers.unhealthy} need attention` : "all healthy",
      },
      {
        id: "incidents",
        label: "incidents",
        value: s.incidents.open,
        tone: s.incidents.critical > 0 ? "critical" : s.incidents.open > 0 ? "warning" : "good",
        trend: s.trends?.incidents ?? created14.counts,
        href: "/incidents?tab=Active",
        title: "View active incidents",
        sub: s.incidents.critical > 0 ? `${s.incidents.critical} critical` : `${s.incidents.autoResolvedToday} auto-res`,
      },
      {
        id: "agents",
        label: "agent off",
        value: s.agents.stale + s.agents.offline,
        unit: `/ ${s.agents.total}`,
        tone: s.agents.offline > 0 ? "critical" : s.agents.stale > 0 ? "warning" : "good",
        trend: s.trends?.agentsOff,
        href: "/agents",
        title: "View agent connection status",
        sub: s.agents.offline > 0 ? `${s.agents.offline} offline` : `${s.agents.connected} connected`,
      },
      {
        id: "failing",
        label: "failing checks",
        value: s.checks.failing,
        unit: `/ ${s.checks.total}`,
        tone: s.checks.failing > 0 ? "critical" : "good",
        trend: s.trends?.failing,
        href: "/websites?status=Down",
        title: "View failing checks & websites",
        sub: `${s.checks.passing} passing`,
      },
    ];
  }, [s, created14]);

  const reload = () => { void summary.reload(); void servers.reload(); void incidents.reload(); void activity.reload(); };

  return (
    <div className="page dash">
      <div className="page-head">
        <div>
          <h1>Every node, connected.</h1>
          <p>One dashboard. All your servers. Complete infrastructure visibility.</p>
        </div>
        <div className="page-actions"><LiveIndicator mode={servers.mode} lastUpdated={servers.lastUpdated} error={summary.error ?? servers.error} refreshing={servers.refreshing} onRefresh={reload} /></div>
      </div>

      {s && s.pipeline.status !== "ok" && (
        <div role="alert" className={`banner ${s.pipeline.status === "stopped" ? "banner-critical" : "banner-warning"}`}>
          <IconAlertTriangle className="icon-svg" />
          <span><strong>Monitoring {pipelineLevel?.label.toLowerCase()}.</strong> {s.pipeline.reasons[0] ?? ""} Do not assume things are healthy.</span>
        </div>
      )}
      {summary.error && !s && <div className="banner banner-critical" role="alert">{summary.error} <Button variant="secondary" size="sm" onClick={() => void summary.reload()}>Retry</Button></div>}

      <FleetMood input={{
        loaded: !!s, servers: s?.servers.total ?? 0, unhealthyServers: s?.servers.unhealthy ?? 0, openIncidents: s?.incidents.open ?? 0, criticalIncidents: s?.incidents.critical ?? 0,
        failingChecks: s?.checks.failing ?? 0, agentsOffline: s?.agents.offline ?? 0, agentsStale: s?.agents.stale ?? 0,
        websitesDown: websites.data ? websites.data.down : null, websitesTotal: websites.data?.total ?? 0, celeryDown: celery.data ? celery.data.filter(isCeleryDown).length : null, monitoringOk: !s || s.pipeline.status === "ok",
      }} />

      <WebsiteCeleryStatus websites={websites.data} celery={celery.data} now={clock} onlyProblems />

      {/* Fleet health hero card */}
      <section className={`hero hero-${heroTone}`} aria-label="Fleet health">
        <div className="hero-copy">
          <span className="eyebrow">Fleet health</span>
          <HeroHeadline total={total} unhealthy={s?.servers.unhealthy ?? 0} unknown={s?.servers.unknown ?? 0} loading={!s} />
          {s && (
            <p className="hero-facts">
              <Link href="/incidents"><strong className={s.incidents.critical > 0 ? "tone-critical" : ""}>{s.incidents.open}</strong> open {s.incidents.open === 1 ? "incident" : "incidents"}{s.incidents.critical > 0 && <> ({s.incidents.critical} critical)</>}</Link>
              <span className="sep" />
              <Link href="/agents"><strong className={s.agents.offline > 0 ? "tone-critical" : s.agents.stale > 0 ? "tone-warning" : ""}>{s.agents.stale + s.agents.offline}</strong> agents not connected</Link>
              <span className="sep" />
              <span><strong className={s.checks.failing > 0 ? "tone-critical" : ""}>{s.checks.failing}</strong> failing checks</span>
            </p>
          )}
          {s && (
            <div className="hero-bar">
              <SegBar height={10} segments={[{ value: s.servers.healthy, tone: "good", label: HEALTH_STATUS.healthy.label }, { value: s.servers.unhealthy, tone: "critical", label: HEALTH_STATUS.unhealthy.label }, { value: s.servers.unknown, tone: "unknown", label: HEALTH_STATUS.unknown.label }]} />
              <div className="legend">
                <span><Dot tone="good" />{s.servers.healthy} {HEALTH_STATUS.healthy.label.toLowerCase()}</span>
                <span><Dot tone="critical" />{s.servers.unhealthy} {HEALTH_STATUS.unhealthy.label.toLowerCase()}</span>
                <span><Dot tone="unknown" />{s.servers.unknown} {HEALTH_STATUS.unknown.label.toLowerCase()}</span>
                <span className="legend-end">AWS {s.servers.aws} · On-Prem {s.servers.onPrem}</span>
              </div>
            </div>
          )}
        </div>
        <div className="hero-grid" aria-label="Server health map">
          {!sorted ? Array.from({ length: 6 }).map((_, i) => <div key={i} className="skeleton tile-skel" />)
            : sorted.length === 0 ? <EmptyState icon={<IconInbox className="icon-svg" />} title="No servers yet" body="Add a server under Servers to see its health here." />
            : sorted.map((r) => (
              <HealthPopover key={r.id} server={r} className={`tile-wrap ${dense ? "dense" : ""}`} block>
                <Link href={`/servers/${r.id}`} className={`tile tile-${r.healthStatus}`} aria-label={`${r.name}: ${HEALTH_STATUS[r.healthStatus].label}`}>
                  <span className="tile-top"><span className={`health-dot ${r.healthStatus}`} />{!dense && <span className="tile-name">{r.name}</span>}</span>
                  {!dense && (
                    <span className="tile-bot">
                      <span className="tile-reason">{r.healthStatus === "unhealthy" ? (r.healthReasons[0] ?? "Unhealthy") : r.healthStatus === "healthy" ? "All checks passing" : AGENT_STATUS[r.agentStatus].label}</span>
                      <span className="tile-meta mono">{r.environment === "aws" ? "AWS" : "On-Prem"} · {heartbeatAgeLabel(r.heartbeatAgeSec)}</span>
                    </span>
                  )}
                </Link>
              </HealthPopover>
            ))}
        </div>
      </section>

      {/* Summary strip (U02: one row of numbers with 24h trends, no cards) */}
      {!s ? <SummaryStripSkeleton count={4} /> : <SummaryStrip items={summaryItems} />}

      {/* Fleet Command Center Bar */}
      {sorted && sorted.length > 0 && (
        <section className="fleet-command-bar" aria-label="Fleet status command center">
          <div className="fleet-bar-header">
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {unhealthy.length > 0 ? (
                <span className="fleet-status-pill critical">
                  <span className="paged-ping" />
                  <IconAlertTriangle className="icon-svg" style={{ width: 12, height: 12 }} />
                  <span>{unhealthy.length} {unhealthy.length === 1 ? "SERVER" : "SERVERS"} DEGRADED</span>
                </span>
              ) : (
                <span className="fleet-status-pill good">
                  <IconCheckCircle className="icon-svg" style={{ width: 12, height: 12 }} />
                  <span>ALL SYSTEMS OPERATIONAL</span>
                </span>
              )}
              <span className="fleet-bar-title">
                Fleet <strong>{sorted.length}</strong> hosts
              </span>
            </div>
            <div className="fleet-stats-group">
              {s && (
                <>
                  <span className="fleet-badge-chip"><HostingTag value="aws" /> <strong>{s.servers.aws}</strong></span>
                  <span className="fleet-badge-chip"><HostingTag value="onprem" /> <strong>{s.servers.onPrem}</strong></span>
                  <span className="fleet-badge-chip"><span className="mono" style={{ color: "var(--text-faint)" }}>Checks:</span> <strong>{s.checks.total}</strong></span>
                </>
              )}
              <Link href="/servers" className="link-quiet" style={{ fontSize: 11.5, fontWeight: 600 }}>Manage fleet &rarr;</Link>
            </div>
          </div>
          <div className="fleet-hosts-grid">
            {sorted.map((r) => {
              const maxMetric = Math.max(r.cpuPercent ?? 0, r.memPercent ?? 0, r.diskPercent ?? 0);
              const isUnhealthy = r.healthStatus === "unhealthy";
              return (
                <HealthPopover key={r.id} server={r} block>
                  <Link
                    href={`/servers/${r.id}`}
                    className={`fleet-host-pill ${isUnhealthy ? "is-unhealthy" : ""}`}
                    title={`${r.name} (${r.hostLabel}) · ${HEALTH_STATUS[r.healthStatus].label}`}
                  >
                    <span className={`health-dot ${r.healthStatus}`} style={{ width: 7, height: 7 }} />
                    <span className="mono host-name" style={{ fontWeight: 600 }}>{r.name}</span>
                    {maxMetric > 0 && (
                      <span className={`fleet-host-stat ${maxMetric >= 90 ? "is-crit" : maxMetric >= 80 ? "is-warn" : ""}`}>
                        {Math.round(maxMetric)}%
                      </span>
                    )}
                  </Link>
                </HealthPopover>
              );
            })}
          </div>
        </section>
      )}

      {/* On-Call Incident Response & Triage Command Card */}
      <OnCallTriageCard
        unhealthyServers={unhealthy}
        openIncidents={incidents.data?.filter((i) => i.status === "open") ?? []}
        failingChecksCount={s?.checks.failing ?? 0}
        totalChecksCount={s?.checks.total ?? 0}
        uptimePct={uptime.data?.fleetUptimePct}
      />

      {/* MTTR & Incident Velocity Reliability Card */}
      <MttrReliabilityCard incidents={incidents.data} />

      {/* Fleet Workloads & Service Mesh Aggregation Card */}
      <FleetWorkloadCard servers={rows} />

      {/* Fleet Resource Saturation & Capacity Headroom Card */}
      <FleetSaturationCard servers={rows} />

      <ProblemsByServer servers={rows} incidents={incidents.data} />
      <ResourceHotspots rows={rows} />

      {/* Incidents + live activity */}
      <div className="dash-grid">
        <Panel title="Incidents" count={openCount > 0 ? `${openCount} open` : undefined} className="span-7" flush
          actions={<Link href="/incidents" className="link-quiet">View all &rarr;</Link>}>
          {!incidentList ? <div className="panel-pad"><Skeleton style={{ height: 160 }} /></div>
            : incidentList.length === 0 ? <EmptyState icon={<IconCheckCircle className="icon-svg" />} title="No incidents" body="All clear — nothing has gone wrong yet." tone="positive" />
            : (
              <ul className="inc-list">
                {incidentList.map((i: IncidentDto) => {
                  const isCrit = i.severity === "critical";
                  const isOpen = i.status === "open";
                  return (
                    <li key={i.id}>
                      <Link href={`/incidents/${i.id}`} className={`inc-row sev-${isOpen ? i.severity : "done"}`}>
                        <span className="inc-accent" />
                        <span className="inc-main">
                          <span className="inc-title">
                            {isOpen && isCrit && <span className="paged-ping" style={{ marginRight: 2 }} />}
                            <span className="truncate">{i.title}</span>
                          </span>
                          <span className="inc-meta">
                            {i.serverName && <span className="mono inc-srv-tag">{i.serverName}</span>}
                            <span className="mono inc-target">{i.target}</span>
                          </span>
                        </span>
                        <span className={`sev-pill ${isOpen ? i.severity : "done"}`}>
                          {i.severity}
                        </span>
                        <StatusTag kind="incident" value={i.status} />
                        <time className="inc-time mono" title={fmtDateTime(i.createdAt)}>
                          {isOpen ? <DownFor since={i.createdAt} compact /> : ageFromIso(i.createdAt)}
                        </time>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
        </Panel>

        <Panel title="Live activity" className="span-5 feed-panel" flush actions={<span className="live-chip live-good"><span className="live-dot" />Live</span>}>
          {!activity.data ? <div className="panel-pad"><Skeleton style={{ height: 160 }} /></div>
            : activity.data.length === 0 ? <EmptyState icon={<IconInbox className="icon-svg" />} title="Quiet so far" body="Health changes, incidents and agent events appear here as they happen." />
            : <div className="feed">{activity.data.map((e) => <ActivityItem key={e.id} e={e} fresh={freshIds.has(e.id)} />)}</div>}
        </Panel>
      </div>

      {/* Mini charts */}
      <div className="dash-grid charts">
        <Panel title="Incidents by severity · 14 days" className="span-3"
          actions={<span className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>14d window</span>}>
          <div className="chart-hero"><span className="big tabular">{created14.counts.reduce((a, b) => a + b, 0)}</span><span className="muted">opened</span></div>
          <StackedBars
            series={[
              { tone: "critical", values: created14BySeverity.critical },
              { tone: "warning", values: created14BySeverity.warning },
              { tone: "info", values: created14BySeverity.other },
            ]}
            labels={created14BySeverity.labels} height={78}
            captions={[created14BySeverity.labels[0], created14BySeverity.labels[created14BySeverity.labels.length - 1]]}
            legend={[{ tone: "critical", label: "Critical" }, { tone: "warning", label: "Warning" }, { tone: "info", label: "Other" }]}
          />
        </Panel>
        <Panel title="Fleet uptime · 30 days" className="span-3"
          actions={uptime.data?.targetPct != null ? (
            <span className={`sla-badge ${(uptime.data?.fleetUptimePct ?? 100) >= uptime.data.targetPct ? "met" : "breached"}`}>
              {(uptime.data?.fleetUptimePct ?? 100) >= uptime.data.targetPct ? "SLA MET" : "SLA RISK"}
            </span>
          ) : undefined}>
          <div className="chart-hero">
            <span className="big tabular">{uptime.data?.fleetUptimePct != null ? `${uptime.data.fleetUptimePct.toFixed(2)}%` : "–"}</span>
            {uptime.data && <span className="muted">target {uptime.data.targetPct}%</span>}
          </div>
          {uptimeSeries.length > 1 ? <Spark values={uptimeSeries} tone="good" height={78} min={Math.min(...uptimeSeries, 95)} max={100} />
            : <div className="chart-empty">No uptime history yet. It builds up as checks report.</div>}
          <div className="chart-caption">
            <span>{uptime.data?.incidentsThisMonth ?? 0} incidents this month</span>
            <Link href="/configuration?tab=thresholds" className="link-quiet">SLA target &rarr;</Link>
          </div>
        </Panel>
        <Panel title="Heartbeat silence" className="span-3" sub="longest silence first"
          actions={<span className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>Top 6</span>}>
          {hbRows.length === 0 ? <div className="chart-empty">No agents have reported yet.</div> : (
            <ul className="hb-list">
              {hbRows.map((r) => {
                const age = r.heartbeatAgeSec ?? 0;
                const w = Math.max(4, Math.min(100, (Math.log10(age + 1) / Math.log10(86_400)) * 100));
                const tone = AGENT_STATUS[r.agentStatus].tone;
                return (
                  <li key={r.id}>
                    <Link href={`/servers/${r.id}`} className="hb-row">
                      <span className="hb-name truncate" style={{ fontWeight: 550 }}>{r.name}</span>
                      <span className="hb-track"><span className="hb-fill" style={{ width: `${w}%`, background: TONE_VAR[tone] }} /></span>
                      <span className={`hb-age mono tone-${tone}`}>{heartbeatAgeLabel(r.heartbeatAgeSec).replace(" ago", "")}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
        <Panel title="Resource pressure" className="span-3" sub="CPU · Mem · Disk"
          actions={<span className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>Top 6</span>}>
          {pressure.length === 0 ? <div className="chart-empty">No resource data yet.</div> : (
            <ul className="press-list">
              {pressure.map((r) => {
                const peak = Math.max(r.cpuPercent ?? 0, r.memPercent ?? 0, r.diskPercent ?? 0);
                const isCrit = peak >= 90;
                const isWarn = peak >= 80;
                return (
                  <li key={r.id}>
                    <Link href={`/servers/${r.id}`} className="press-row">
                      <span className="press-name truncate" style={{ fontWeight: 550 }}>{r.name}</span>
                      <span className="press-meters">
                        <Meter value={r.cpuPercent} label="CPU" thin />
                        <Meter value={r.memPercent} label="Memory" thin />
                        <Meter value={r.diskPercent} label="Disk" thin />
                      </span>
                      <span className={`press-max mono ${isCrit ? "is-crit" : isWarn ? "is-warn" : ""}`}>{Math.round(peak)}%</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>

      {/* Synthetic Probes & Service Latency Uptime Card */}
      <ServiceLatencyCard uptime={uptime.data} />

      {/* Synthetic Response Latency Percentiles & SSL Expiry Radar */}
      <SyntheticLatencyRadarCard uptime={uptime.data} />

      {/* Change Intelligence & Deployment Correlation Card */}
      <ChangeIntelligenceCard activity={activity.data} />

      {/* Monitoring Engine & Pipeline Health Card */}
      <WorkerPipelineCard />

      {/* Attention lists */}
      <div className="dash-grid">
        <Panel title="Servers needing attention" count={unhealthy.length} className="span-7" flush actions={<Link href="/servers" className="link-quiet">All servers &rarr;</Link>}>
          {!rows ? <div className="panel-pad"><Skeleton style={{ height: 120 }} /></div>
            : unhealthy.length === 0 ? <EmptyState icon={<IconCheckCircle className="icon-svg" />} title="All servers healthy" body="No server is currently reporting a problem." tone="positive" />
            : (
              <ul className="att-list">
                {unhealthy.map((r) => (
                  <li key={r.id}>
                    <Link href={`/servers/${r.id}`} className="att-row">
                      <span className="health-dot unhealthy" />
                      <span className="att-main">
                        <span className="att-name">
                          <span>{r.name}</span>
                          <HostingTag value={r.environment} />
                        </span>
                        <span className="att-why">
                          {r.healthReasons[0] ?? "Unhealthy"}
                          {r.healthReasons.length > 1 && <span className="muted"> +{r.healthReasons.length - 1} more failing</span>}
                        </span>
                      </span>
                      <StatusTag kind="agent" value={r.agentStatus} />
                      <span className="att-hb mono">{heartbeatAgeLabel(r.heartbeatAgeSec)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
        </Panel>
        <Panel title="Failing checks" count={failing.length} className="span-5" flush>
          {!rows ? <div className="panel-pad"><Skeleton style={{ height: 120 }} /></div>
            : failing.length === 0 ? <EmptyState icon={<IconWifiOff className="icon-svg" />} title="Nothing failing" body="Every active check is passing." tone="positive" />
            : (
              <ul className="att-list">
                {failing.slice(0, 8).map((f) => (
                  <li key={`${f.serverId}:${f.checkId}`}>
                    <Link href={`/servers/${f.serverId}?tab=checks`} className="att-row">
                      <Dot tone="critical" />
                      <span className="att-main">
                        <span className="att-name mono">{f.name}</span>
                        <span className="att-why" style={{ color: "var(--text-faint)" }}>
                          <span className="mono" style={{ color: "var(--text-secondary)", fontWeight: 600 }}>{f.serverName}</span> · {CATEGORY_LABEL[f.category]}
                        </span>
                      </span>
                      <span className="att-hb mono">
                        <CheckDownFor serverId={f.serverId} checkId={f.checkId} fallback={ageFromIso(f.since)} />
                      </span>
                    </Link>
                  </li>
                ))}
                {failing.length > 8 && <li className="att-more">+{failing.length - 8} more failing</li>}
              </ul>
            )}
        </Panel>
      </div>
    </div>
  );
}
