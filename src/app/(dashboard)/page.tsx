"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { IncidentDto, ServerDto, StatusEventDto } from "@/lib/api-types";
import { api, legacyGet, type UptimeOverview } from "@/lib/api-client";
import { ResourceHotspots } from "@/components/server/ResourceHotspots";
import { useLiveData } from "@/lib/useLiveData";
import { useActivity } from "@/lib/useActivity";
import { type Tone } from "@/lib/status";
import { PIPELINE_LEVEL, ageFromIso, CATEGORY_LABEL, fmtDateTime } from "@/lib/ui-format";
import { EVENT_META, dayBuckets, dayBucketsBySeverity, meanSeries } from "@/lib/ui-activity";
import { CheckDownFor, DownFor } from "@/components/features/f03-downfor";
import { WebsiteStatus } from "@/components/WebsiteStatus";
import { useNow } from "@/components/features/f08-tv/useTvClock";
import { StatusTag } from "@/components/Badges";
import { LiveIndicator } from "@/components/LiveIndicator";
import { Dot, Spark, StackedBars, TONE_VAR } from "@/components/viz";
import { EmptyState, Panel } from "@/components/ui";
import { IconAlertTriangle, IconCheckCircle, IconInbox, IconWifiOff } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ProblemsByServer } from "@/components/features/f02-grouped/ProblemsByServer";
import { OnCallTriageCard } from "@/components/dashboard/OnCallTriageCard";
import { FleetWorkloadCard } from "@/components/dashboard/FleetWorkloadCard";
import { ServiceLatencyCard } from "@/components/dashboard/ServiceLatencyCard";
import { MttrReliabilityCard } from "@/components/dashboard/MttrReliabilityCard";
import { FleetSaturationCard } from "@/components/dashboard/FleetSaturationCard";
import { SyntheticLatencyRadarCard } from "@/components/dashboard/SyntheticLatencyRadarCard";
import { ChangeIntelligenceCard } from "@/components/dashboard/ChangeIntelligenceCard";
import { WorkerPipelineCard } from "@/components/dashboard/WorkerPipelineCard";
import { StatusBanner } from "@/components/dashboard/StatusBanner";
import { FleetTable } from "@/components/dashboard/FleetTable";
import { SetupChecklist } from "@/components/dashboard/SetupChecklist";
import { UpdatedAgo } from "@/components/dashboard/UpdatedAgo";

type Failing = ServerDto["failing"][number] & { serverId: string; serverName: string };

const SEV_RANK = { critical: 0, warning: 1, info: 2 } as const;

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
  const clock = useNow(30_000);
  const uptime = useLiveData(() => legacyGet<UptimeOverview>("/uptime"), "uptime", false);
  const activity = useActivity(24);
  const [reportsOpen, setReportsOpen] = useState(false);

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

  const unhealthy = useMemo(() => rows?.filter((x) => x.healthStatus === "unhealthy") ?? [], [rows]);
  const failing = useMemo<Failing[]>(() => rows?.flatMap((x) => x.failing.map((f) => ({ ...f, serverId: x.id, serverName: x.name }))) ?? [], [rows]);
  const openIncidents = useMemo(() => incidents.data?.filter((i) => i.status === "open") ?? [], [incidents.data]);
  const incidentList = useMemo(() => {
    if (!incidents.data) return null;
    // Home page shows what is open right now, worst first; history lives on /incidents.
    return incidents.data.filter((i) => i.status === "open").sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || b.createdAt.localeCompare(a.createdAt)).slice(0, 8);
  }, [incidents.data]);
  const created14 = useMemo(() => dayBuckets((incidents.data ?? []).map((i) => i.createdAt), 14), [incidents.data]);
  const created14BySeverity = useMemo(() => dayBucketsBySeverity(incidents.data ?? [], 14), [incidents.data]);
  const uptimeSeries = useMemo(() => meanSeries((uptime.data?.checks ?? []).map((c) => c.history)), [uptime.data]);

  const pipelineLevel = s ? PIPELINE_LEVEL[s.pipeline.status] : null;
  const lastUpdated = summary.lastUpdated && servers.lastUpdated ? (summary.lastUpdated < servers.lastUpdated ? summary.lastUpdated : servers.lastUpdated) : (summary.lastUpdated ?? servers.lastUpdated);

  const reload = () => { void summary.reload(); void servers.reload(); void incidents.reload(); void activity.reload(); void websites.reload(); };

  return (
    <div className="page dash">
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p><UpdatedAgo at={lastUpdated} /></p>
        </div>
        <div className="page-actions"><LiveIndicator mode={servers.mode} lastUpdated={null} error={summary.error ?? servers.error} refreshing={servers.refreshing} onRefresh={reload} /></div>
      </div>

      {s && s.pipeline.status !== "ok" && (
        <div role="alert" className={`banner ${s.pipeline.status === "stopped" ? "banner-critical" : "banner-warning"}`}>
          <IconAlertTriangle className="icon-svg" />
          <span><strong>Monitoring {pipelineLevel?.label.toLowerCase()}.</strong> {s.pipeline.reasons[0] ?? ""} Do not assume things are healthy.</span>
        </div>
      )}
      {summary.error && !s && <div className="banner banner-critical" role="alert">{summary.error} <Button variant="secondary" size="sm" onClick={() => void summary.reload()}>Retry</Button></div>}

      <StatusBanner summary={s} websitesDown={websites.data?.down ?? 0} error={summary.error} />

      <SetupChecklist summary={s} />

      <FleetTable servers={rows} error={servers.error} onRetry={() => void servers.reload()} />

      {/* Open incidents + failing checks */}
      <div className="dash-grid">
        <Panel title="Open incidents" count={openIncidents.length > 0 ? `${openIncidents.length} open` : undefined} className="span-7" flush
          actions={<Link href="/incidents" className="link-quiet">View all &rarr;</Link>}>
          {!incidentList ? <div className="panel-pad" aria-busy="true"><Skeleton style={{ height: 120 }} /></div>
            : incidentList.length === 0 ? <EmptyState icon={<IconCheckCircle className="icon-svg" />} title="No open incidents" body="Nothing is broken right now." tone="positive" />
            : (
              <ul className="inc-list">
                {incidentList.map((i: IncidentDto) => {
                  const isCrit = i.severity === "critical";
                  return (
                    <li key={i.id}>
                      <Link href={`/incidents/${i.id}`} className={`inc-row sev-${i.severity}`}>
                        <span className="inc-accent" />
                        <span className="inc-main">
                          <span className="inc-title">
                            {isCrit && <span className="paged-ping" style={{ marginRight: 2 }} />}
                            <span className="truncate">{i.title}</span>
                          </span>
                          <span className="inc-meta">
                            {i.serverName && <span className="mono inc-srv-tag">{i.serverName}</span>}
                            <span className="mono inc-target">{i.target}</span>
                          </span>
                        </span>
                        <span className={`sev-pill ${i.severity}`}>{i.severity}</span>
                        <StatusTag kind="incident" value={i.status} />
                        <time className="inc-time mono" title={fmtDateTime(i.createdAt)}><DownFor since={i.createdAt} compact /></time>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
        </Panel>

        <Panel title="Failing checks" count={failing.length} className="span-5" flush>
          {!rows ? <div className="panel-pad" aria-busy="true"><Skeleton style={{ height: 120 }} /></div>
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

      {/* Slowest checks (renders nothing until synthetic checks exist) */}
      <ServiceLatencyCard uptime={uptime.data} />

      {/* Reports: everything else, collapsed. Content mounts only once opened. */}
      <details className="dash-reports" style={{ marginTop: 16 }} onToggle={(e) => setReportsOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary style={{ cursor: "pointer", fontSize: 14, fontWeight: 650, padding: "10px 4px" }}>
          Reports <span className="muted" style={{ fontWeight: 400, fontSize: 12.5 }}>· reliability, saturation, workloads, activity, trends</span>
        </summary>
        {reportsOpen && (
          <div style={{ display: "grid", gap: 16, marginTop: 8 }}>
            <WebsiteStatus websites={websites.data} now={clock} onlyProblems />
            <MttrReliabilityCard incidents={incidents.data} />
            <FleetSaturationCard servers={rows} />
            <OnCallTriageCard
              unhealthyServers={unhealthy}
              openIncidents={openIncidents}
              failingChecksCount={s?.checks.failing ?? 0}
              totalChecksCount={s?.checks.total ?? 0}
              uptimePct={uptime.data?.fleetUptimePct}
            />
            <FleetWorkloadCard servers={rows} />
            <ProblemsByServer servers={rows} incidents={incidents.data} />
            <ResourceHotspots rows={rows} />

            <div className="dash-grid charts">
              <Panel title="Incidents by severity · 14 days" className="span-6">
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
              <Panel title="Fleet uptime · 30 days" className="span-6"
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
            </div>

            <Panel title="Live activity" className="feed-panel" flush>
              {!activity.data ? <div className="panel-pad"><Skeleton style={{ height: 120 }} /></div>
                : activity.data.length === 0 ? <EmptyState icon={<IconInbox className="icon-svg" />} title="Quiet so far" body="Health changes, incidents and agent events appear here as they happen." />
                : <div className="feed">{activity.data.map((e) => <ActivityItem key={e.id} e={e} fresh={freshIds.has(e.id)} />)}</div>}
            </Panel>

            <SyntheticLatencyRadarCard uptime={uptime.data} />
            <ChangeIntelligenceCard activity={activity.data} />
            <WorkerPipelineCard />
          </div>
        )}
      </details>
    </div>
  );
}
