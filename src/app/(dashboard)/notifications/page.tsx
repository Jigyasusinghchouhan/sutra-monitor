"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { NotificationChannelStats, NotificationDto } from "@/lib/api-types";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { NOTIFICATION_STATUS } from "@/lib/status";
import { CHANNEL_LABEL, RANK, ageFromIso, fmtDateTime } from "@/lib/ui-format";
import { DataTable, type Column, type FilterDef } from "@/components/DataTable";
import { StatusTag, statusOptions } from "@/components/Badges";
import { LiveIndicator } from "@/components/LiveIndicator";
import { Bars, Dot, Ring } from "@/components/viz";
import { Panel } from "@/components/ui";
import { dayBuckets } from "@/lib/ui-activity";
import { IconBell } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

const retriable = (n: NotificationDto) => n.status === "failed" || n.status === "skipped";

export default function NotificationsPage() {
  const { data, error, reload, mode, lastUpdated, refreshing } = useLiveData(() => api.notifications(), "notifications");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "critical"; text: string } | null>(null);

  async function retry(n: NotificationDto) {
    setBusy(n.id); setNotice(null);
    try { await api.retryNotification(n.id); setNotice({ tone: "good", text: `Retry queued for “${n.incidentTitle}” (${n.channelLabel}).` }); await reload(); }
    catch (e) { setNotice({ tone: "critical", text: e instanceof Error ? e.message : "Could not queue retry." }); }
    finally { setBusy(null); }
  }

  const channelCards = useMemo(() => {
    const byKey = new Map<string, NotificationChannelStats>((data?.channels ?? []).map((c) => [c.channel, c]));
    const keys = Array.from(new Set(["teams", "smtp", ...byKey.keys()]));
    return keys.map((k) => ({ key: k, stats: byKey.get(k) }));
  }, [data]);
  const failed14 = useMemo(() => dayBuckets((data?.notifications ?? []).filter((n) => n.status === "failed").map((n) => n.createdAt), 14), [data]);
  const servers = useMemo(() => Array.from(new Map((data?.notifications ?? []).filter((n) => n.serverId).map((n) => [n.serverId!, n.serverName ?? n.serverId!])).entries()).sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label })), [data]);
  const eventTypes = useMemo(() => Array.from(new Map((data?.notifications ?? []).map((n) => [n.eventType, n.typeLabel])).entries()).map(([value, label]) => ({ value, label })), [data]);

  const columns: Column<NotificationDto>[] = [
    { key: "type", header: "Type", sortValue: (r) => r.typeLabel, render: (r) => r.typeLabel },
    { key: "incident", header: "Incident", wrap: true, sortValue: (r) => r.incidentTitle, render: (r) => <Link href={`/incidents/${r.incidentId}`} className="link-accent cell-title">{r.incidentTitle}</Link> },
    { key: "server", header: "Server", sortValue: (r) => r.serverName, render: (r) => (r.serverId ? <Link href={`/servers/${r.serverId}`} className="link-accent">{r.serverName}</Link> : <span className="muted">Worker-run</span>) },
    { key: "channel", header: "Channel", sortValue: (r) => r.channelLabel, render: (r) => r.channelLabel },
    { key: "status", header: "Status", sortValue: (r) => RANK.notification[r.status], render: (r) => <StatusTag kind="notification" value={r.status} /> },
    { key: "sent", header: "Sent", sortValue: (r) => r.sentAt ?? r.createdAt, render: (r) => (r.sentAt ? <span className="mono" title={fmtDateTime(r.sentAt)}>{ageFromIso(r.sentAt)}</span> : <span className="muted" title={`Created ${fmtDateTime(r.createdAt)}`}>Not sent</span>) },
    { key: "info", header: "Error / retry info", wrap: true, render: (r) => {
      const parts: string[] = [];
      if (r.retryCount > 0) parts.push(`${r.retryCount} ${r.retryCount === 1 ? "retry" : "retries"}`);
      if (r.status === "retrying" && r.nextAttemptAt) parts.push(`next ${fmtDateTime(r.nextAttemptAt)}`);
      const detail = r.error ?? r.skipReason;
      return parts.length || detail ? <span><span style={{ color: r.error ? "var(--critical-text)" : undefined }}>{detail ?? ""}</span>{parts.length > 0 && <span className="cell-sub">{parts.join(" · ")}</span>}</span> : <span className="muted">–</span>;
    } },
    { key: "actions", header: "Actions", align: "right", render: (r) => (retriable(r) ? <Button variant="secondary" size="sm" disabled={busy === r.id} onClick={() => void retry(r)}>{busy === r.id ? "Queuing…" : "Retry"}</Button> : null) },
  ];
  const filters: FilterDef<NotificationDto>[] = [
    { type: "select", key: "status", label: "Status", options: statusOptions("notification"), match: (r, v) => r.status === v },
    { type: "select", key: "channel", label: "Channel", options: Object.entries(CHANNEL_LABEL).map(([value, label]) => ({ value, label })), match: (r, v) => r.channel === v },
    { type: "select", key: "type", label: "Type", options: eventTypes, match: (r, v) => r.eventType === v },
    { type: "select", key: "server", label: "Server", options: servers, match: (r, v) => r.serverId === v },
    { type: "dateRange", key: "date", label: "Created", getDate: (r) => r.createdAt },
  ];

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Notifications</h1><p>Delivery history for incident alerts. Channel settings live under Configuration.</p></div>
        <div className="page-actions"><LiveIndicator mode={mode} lastUpdated={lastUpdated} error={error} refreshing={refreshing} onRefresh={() => void reload()} /><Button asChild variant="secondary" size="sm"><Link href="/configuration?tab=notifications">Channel settings</Link></Button></div>
      </div>

      <div className="dash-grid">
        <Panel title="Channel delivery" sub="last 30 days" className="span-8" flush>
          <div className="chan-row">
            {!data ? <div className="panel-pad" style={{ flex: 1 }}><Skeleton style={{ height: 110 }} /></div> : channelCards.map(({ key, stats }) => {
              const done = stats ? stats.sent + stats.failed : 0;
              const rate = stats && done > 0 ? (stats.sent / done) * 100 : null;
              const tone = rate == null ? "unknown" : rate >= 99 ? "good" : rate >= 90 ? "warning" : "critical";
              return (
                <div key={key} className="chan">
                  <Ring value={rate ?? 0} tone={tone} size={64} stroke={7}><span className="ring-pct tabular">{rate == null ? "–" : `${Math.round(rate)}%`}</span></Ring>
                  <div className="chan-body">
                    <strong>{CHANNEL_LABEL[key] ?? key}</strong>
                    <span className="chan-line tabular"><Dot tone="good" />{stats?.sent ?? 0} {NOTIFICATION_STATUS.sent.label.toLowerCase()}<Dot tone="critical" />{stats?.failed ?? 0} {NOTIFICATION_STATUS.failed.label.toLowerCase()}</span>
                    <span className="chan-line tabular"><Dot tone="warning" />{stats?.pending ?? 0} {NOTIFICATION_STATUS.pending.label.toLowerCase()}<Dot tone="unknown" />{stats?.skipped ?? 0} {NOTIFICATION_STATUS.skipped.label.toLowerCase()}</span>
                    <span className="muted chan-last">{stats?.lastSentAt ? `Last sent ${ageFromIso(stats.lastSentAt)}` : stats ? "Never sent" : "No deliveries yet"}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>
        <Panel title="Failures · 14 days" className="span-4" sub="failed deliveries per day">
          {!data ? <Skeleton style={{ height: 80 }} /> : <Bars values={failed14.counts} labels={failed14.labels} tone="critical" height={80} captions={[failed14.labels[0], failed14.labels[failed14.labels.length - 1]]} />}
        </Panel>
      </div>
      {notice && <div className={`banner banner-${notice.tone}`} role="status">{notice.text}<Button variant="ghost" size="sm" style={{ marginLeft: "auto" }} onClick={() => setNotice(null)}>Dismiss</Button></div>}

      <DataTable title="Notification history" rows={data?.notifications ?? null} error={error} onRetry={() => void reload()} rowKey={(r) => r.id} columns={columns} filters={filters}
        searchText={(r) => `${r.incidentTitle} ${r.serverName ?? ""} ${r.typeLabel} ${r.channelLabel} ${r.error ?? ""}`} searchPlaceholder="Search notifications…" defaultSort={{ key: "sent", dir: "desc" }}
        rowClassName={(r) => (r.status === "failed" ? "dt-row-bad" : undefined)} emptyIcon={<IconBell className="icon-svg" />} emptyTitle="No notifications yet" emptyBody="Notifications appear when incidents open, recover or escalate." storageKey="notifications" viewsKey="notifications" />
    </div>
  );
}
