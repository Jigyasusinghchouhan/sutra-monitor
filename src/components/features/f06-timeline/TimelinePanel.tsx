"use client";

import "./f06.css";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type ComponentType } from "react";
import { useLiveData } from "@/lib/useLiveData";
import { fmtDateTime } from "@/lib/ui-format";
import { fetchServerTimeline } from "@/lib/features/f06-timeline-client";
import { TIMELINE_FILTERS, countByFilter, filterTimeline, isTimelineFilter, newEntryIds, relativeTime } from "@/lib/features/f06-timeline";
import type { TimelineEntry, TimelineFilter, TimelineKind } from "@/lib/features/f06-types";
import {
  IconActivity, IconAlertCircle, IconAlertTriangle, IconBell, IconBox, IconCheckCircle, IconInbox, IconRefreshCw,
  IconSettings, IconSliders, IconWifi, IconWifiOff, type IconProps,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const LIMIT = 50;
const FLASH_MS = 2400;
const TICK_MS = 30_000;

const KIND_ICON: Record<TimelineKind, ComponentType<IconProps>> = {
  "service.failed": IconAlertCircle,
  "service.recovered": IconCheckCircle,
  "docker.failed": IconBox,
  "docker.recovered": IconBox,
  "agent.connected": IconWifi,
  "agent.disconnected": IconWifiOff,
  "incident.opened": IconAlertTriangle,
  "incident.acknowledged": IconBell,
  "incident.auto_resolved": IconCheckCircle,
  "incident.resolved": IconCheckCircle,
  "restart.requested": IconRefreshCw,
  "monitoring.on": IconSliders,
  "monitoring.off": IconSliders,
  "config.changed": IconSettings,
  other: IconActivity,
};

/** F06 — "Recent changes" panel on the server dashboard: the last 50 events for this server, newest first, live. */
export function TimelinePanel({ serverId }: { serverId: string }) {
  const headingId = useId();
  const [filter, setFilter] = useState<TimelineFilter>("all");
  // useLiveData refetches on every SSE push and falls back to polling (7 s) when the stream is down.
  const { data, error, loading, reload } = useLiveData(() => fetchServerTimeline(serverId, LIMIT), `f06-timeline:${serverId}`);
  const events = useMemo(() => data?.events ?? [], [data]);

  // Relative times re-render on a slow tick (and on every refresh).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => { if (data) setNow(Date.now()); }, [data]);

  // Flash rows appended since the previous load (not on the first load, nor after switching servers).
  const previous = useRef<{ serverId: string; events: TimelineEntry[] } | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!data) return;
    const prev = previous.current && previous.current.serverId === serverId ? previous.current.events : null;
    previous.current = { serverId, events: data.events };
    const ids = newEntryIds(prev, data.events);
    if (ids.size === 0) return;
    setFresh(ids);
    const t = window.setTimeout(() => setFresh(new Set()), FLASH_MS);
    return () => window.clearTimeout(t);
  }, [data, serverId]);

  const counts = useMemo(() => countByFilter(events), [events]);
  const visible = useMemo(() => filterTimeline(events, filter), [events, filter]);

  return (
    <section className="panel f06-timeline" aria-labelledby={headingId}>
      <div className="panel-head f06-head">
        <div className="panel-title">
          <h2 id={headingId}>Recent changes</h2>
          <span className="panel-sub">{data ? `Last ${events.length} ${events.length === 1 ? "event" : "events"}` : "Failures, recoveries and actions"}</span>
        </div>
        <ToggleGroup type="single" variant="Sutra" className="range-toggle f06-filters" aria-label="Filter timeline" value={filter}
          onValueChange={(v) => { if (isTimelineFilter(v)) setFilter(v); }}>
          {TIMELINE_FILTERS.map((f) => (
            <ToggleGroupItem key={f.value} value={f.value} className={f.value === filter ? "active" : undefined} aria-label={`${f.label} (${counts[f.value]})`}>
              {f.label}{data && <span className="f06-count tabular">{counts[f.value]}</span>}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <div className="panel-body f06-body">
        {loading && !data ? (
          <div className="f06-skeleton" aria-busy="true" aria-label="Loading recent changes">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} style={{ height: 38, marginBottom: 10 }} />)}
          </div>
        ) : error && !data ? (
          <div className="error-state" role="alert">
            <strong>{error}</strong>
            <Button variant="secondary" size="sm" onClick={() => void reload()}>Retry</Button>
          </div>
        ) : visible.length === 0 ? (
          <div className="empty-state">
            <IconInbox className="icon-svg" />
            <strong>{filter === "all" ? "No recent changes" : `No ${TIMELINE_FILTERS.find((f) => f.value === filter)?.label.toLowerCase() ?? "events"}`}</strong>
            <span>{filter === "all" ? "Failures, recoveries, restarts and configuration changes for this server will appear here." : "Nothing in the last events matches this filter."}</span>
          </div>
        ) : (
          <>
            {error && <div className="banner banner-warning f06-stale" role="status">Showing the last loaded events: {error}</div>}
            <ol className="f06-list" aria-live="polite" aria-relevant="additions">
              {visible.map((e) => <TimelineRow key={e.id} entry={e} now={now} fresh={fresh.has(e.id)} />)}
            </ol>
          </>
        )}
      </div>
    </section>
  );
}

function TimelineRow({ entry, now, fresh }: { entry: TimelineEntry; now: number; fresh: boolean }) {
  const Icon = KIND_ICON[entry.kind] ?? IconActivity;
  return (
    <li className={`f06-item f06-cat-${entry.category}${fresh ? " f06-fresh" : ""}`}>
      <span className="f06-marker" aria-hidden="true"><Icon className="icon-svg" /></span>
      <div className="f06-content">
        <div className="f06-line">
          {entry.href
            ? <Link href={entry.href} className="f06-title link-accent">{entry.title}</Link>
            : <span className="f06-title">{entry.title}</span>}
          <time className="f06-time tabular" dateTime={entry.at} title={fmtDateTime(entry.at)}>{relativeTime(entry.at, now)}</time>
        </div>
        {entry.detail && <p className="f06-detail">{entry.detail}</p>}
      </div>
    </li>
  );
}
