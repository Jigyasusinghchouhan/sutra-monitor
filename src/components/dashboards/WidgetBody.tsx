"use client";

import Link from "next/link";
import { EmptyState, Skeleton, StatusPill, type Status } from "@/components/ui";
import { formatNumber, parseInline, parseMarkdown, thresholdTone, type Widget } from "@/lib/dashboards";
import type { WidgetData } from "@/lib/dashboards-client";
import { DashboardChart } from "./DashboardChart";

const TONE_STATUS: Record<string, Status> = { good: "good", warning: "warning", critical: "critical", unknown: "unknown" };
const SEV_STATUS: Record<string, Status> = { critical: "critical", warning: "warning", info: "info" };

function Inline({ text }: { text: string }) {
  return <>{parseInline(text).map((n, i) => n.kind === "bold" ? <strong key={i}>{n.text}</strong>
    : n.kind === "code" ? <code key={i}>{n.text}</code>
    : n.kind === "link" ? <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">{n.text}</a>
    : <span key={i}>{n.text}</span>)}</>;
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="dash-md">
      {parseMarkdown(text).map((b, i) => b.kind === "heading"
        ? (b.level === 1 ? <h1 key={i}><Inline text={b.text} /></h1> : b.level === 2 ? <h2 key={i}><Inline text={b.text} /></h2> : <h3 key={i}><Inline text={b.text} /></h3>)
        : b.kind === "list" ? <ul key={i}>{b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}</ul>
        : <p key={i}><Inline text={b.text} /></p>)}
    </div>
  );
}

function chartUnit(widget: Widget): string {
  if (widget.config.type !== "timeseries") return "";
  const sources = new Set(widget.config.series.map((s) => s.source));
  if (sources.size === 1 && sources.has("server")) return "%";
  if (sources.size === 1 && sources.has("check_latency")) return " ms";
  return "";
}

export function WidgetBody({ widget, data, loading, error, links = true }: { widget: Widget; data: WidgetData | null; loading: boolean; error: string | null; links?: boolean }) {
  const cfg = widget.config;
  if (cfg.type === "markdown") return <Markdown text={cfg.text} />;
  if (error && !data) return <EmptyState compact title="Could not load" description={error} />;
  if (!data) return loading ? <Skeleton height={60} /> : null;
  if (data.kind === "unresolved") return <EmptyState compact title={`Choose a value for $${data.variable}`} description="Use the dropdown above the dashboard." />;
  if (data.kind === "timeseries") return <DashboardChart series={data.series} unit={chartUnit(widget)} />;
  if (data.kind === "number" && cfg.type === "number") {
    return <div className="dash-big tabular" data-tone={thresholdTone(data.value, cfg.thresholds)}>{formatNumber(data.value, cfg.decimals, cfg.unit)}</div>;
  }
  if (data.kind === "statuslist") {
    if (!data.items.length) return <EmptyState compact title="Nothing to show" description="No matching items." />;
    return (
      <ul className="dash-list">
        {data.items.map((it) => (
          <li key={it.id}>
            {links && it.href ? <Link href={it.href}>{it.name}</Link> : <span>{it.name}</span>}
            <StatusPill size="sm" status={TONE_STATUS[it.tone] ?? "unknown"} label={it.detail || it.tone} />
          </li>
        ))}
      </ul>
    );
  }
  if (data.kind === "incidents") {
    if (!data.items.length) return <EmptyState compact tone="positive" title="No incidents" />;
    return (
      <ul className="dash-list">
        {data.items.map((it) => (
          <li key={it.id}>
            {links ? <Link href={`/incidents/${it.id}`} title={it.summary}>{it.checkName}{it.serverName ? ` · ${it.serverName}` : ""}</Link> : <span title={it.summary}>{it.checkName}{it.serverName ? ` · ${it.serverName}` : ""}</span>}
            <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
              <span style={{ color: "var(--text-faint)", fontSize: "var(--fs-xs)" }}>{new Date(it.openedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
              <StatusPill size="sm" status={SEV_STATUS[it.severity] ?? "unknown"} label={it.severity} />
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return null;
}
