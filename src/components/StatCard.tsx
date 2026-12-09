"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { MetricPoint } from "@/lib/api-types";
import { COMPONENT_STATUS, type Tone } from "@/lib/status";
import { METRIC_LEVEL, pct } from "@/lib/ui-format";
import { Dot, Meter, SegBar, Spark, TrendChart } from "./viz";
import { Button } from "@/components/ui/button";
import { IconAlertTriangle, IconCpu, IconDatabase, IconHardDrive } from "./icons";

/** Fixed-width inline trend (kept for callers that need an exact size). Prefer <Spark/> for fluid layouts. */
export function Sparkline({ values, tone = "info", width = 96, height = 30, label }: { values: number[]; tone?: Tone; width?: number; height?: number; label?: string }) {
  return <span style={{ display: "inline-block", width }}><Spark values={values} tone={tone} height={height} label={label} /></span>;
}

type StatProps = {
  label: string; value: ReactNode; sub?: ReactNode; tone?: Tone; trend?: number[]; href?: string; onClick?: () => void; children?: ReactNode; title?: string;
};

/** Headline number cell. Cells sit in a `.stat-grid` strip separated by hairlines (not individual boxes). */
export function StatCard({ label, value, sub, tone = "unknown", trend, href, onClick, children, title }: StatProps) {
  const inner = (
    <>
      <span className="stat-card-label">{label}</span>
      <span key={String(value)} className={`stat-card-value bump tabular tone-${tone === "unknown" || tone === "info" ? "none" : tone}`}>{value}</span>
      {sub && <span className="stat-card-sub">{sub}</span>}
      {trend && trend.length > 1 && <span className="stat-card-trend"><Spark values={trend} tone={tone === "unknown" ? "accent" : tone} height={28} label={`${label} trend`} /></span>}
      {children}
    </>
  );
  const cls = `stat-card tone-${tone}`;
  if (href) return <Link href={href} className={`${cls} clickable`} title={title}>{inner}</Link>;
  if (onClick) return <Button variant="unstyled" type="button" className={`${cls} clickable`} onClick={onClick} title={title}>{inner}</Button>;
  return <div className={cls} title={title}>{inner}</div>;
}

function metricIcon(label: string) {
  const l = label.toLowerCase();
  if (l.includes("cpu")) return <IconCpu className="icon-svg" style={{ width: 13, height: 13 }} />;
  if (l.includes("mem")) return <IconDatabase className="icon-svg" style={{ width: 13, height: 13 }} />;
  if (l.includes("disk")) return <IconHardDrive className="icon-svg" style={{ width: 13, height: 13 }} />;
  return null;
}

/** CPU / memory / disk: current value, level (from the API's own thresholds) and a trend chart with the warn / crit lines. */
export function MetricCard({ label, point, trend }: { label: string; point: MetricPoint | undefined; trend?: number[] }) {
  const level = METRIC_LEVEL[point?.status ?? "unknown"];
  const hasTrend = (trend?.length ?? 0) > 1;
  const isCritical = level.tone === "critical";
  const peak = trend && trend.length > 0 ? Math.max(...trend) : null;

  return (
    <div className={`mcard tone-${level.tone} ${isCritical ? "is-paged" : ""}`}>
      <div className="mcard-head">
        <span className="mcard-label" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          {metricIcon(label)}
          <span>{label}</span>
        </span>
        {isCritical ? (
          <span className="mcard-paged-beacon" title={`Critical: ${label} is at ${pct(point?.percent ?? null, 0)}, exceeding the ${point?.criticalAt}% limit`}>
            <span className="paged-ping" />
            <IconAlertTriangle className="icon-svg" style={{ width: 11, height: 11 }} />
            <span>CRITICAL</span>
          </span>
        ) : (
          <span className={`mcard-level status-${level.tone}`}><Dot tone={level.tone} />{level.label}</span>
        )}
      </div>
      <div className="mcard-value">
        <span key={String(point?.percent)} className={`bump tabular tone-${level.tone === "unknown" ? "none" : level.tone}`}>
          {pct(point?.percent ?? null, 0)}
        </span>
      </div>
      {hasTrend ? (
        <TrendChart values={trend!} tone={level.tone === "unknown" ? "accent" : level.tone} warn={point?.warningAt} crit={point?.criticalAt} height={84} />
      ) : (
        <div className="mcard-meter"><Meter value={point?.percent} warn={point?.warningAt} crit={point?.criticalAt} label={label} /></div>
      )}
      <div className="mcard-foot">
        {point ? (
          <span>
            Warn {point.warningAt}% &middot; Crit {point.criticalAt}%
            {peak != null && <strong style={{ marginLeft: 6, color: peak >= (point.criticalAt ?? 90) ? "var(--critical-text)" : "var(--text-secondary)" }}>&middot; Peak {Math.round(peak)}%</strong>}
          </span>
        ) : "No data yet"}
      </div>
    </div>
  );
}

/** Running | Failed pair whose halves are toggle buttons (aria-pressed) that filter a list below. */
export function SplitCountCard({ label, running, failed, active, onToggle, sub }: { label: string; running: number; failed: number; active: "running" | "failed" | null; onToggle: (which: "running" | "failed") => void; sub?: ReactNode }) {
  const hasFailures = failed > 0;
  return (
    <div className={`mcard split tone-${hasFailures ? "critical" : "good"} ${hasFailures ? "is-paged" : ""}`}>
      <div className="mcard-head">
        <span className="mcard-label">{label}</span>
        {hasFailures ? (
          <span className="split-paged-beacon" title={`${failed} ${label.toLowerCase()} failed`}>
            <span className="paged-ping" />
            <IconAlertTriangle className="icon-svg" style={{ width: 11, height: 11 }} />
            <span>{failed} FAILED</span>
          </span>
        ) : sub ? (
          <span className="mcard-sub">{sub}</span>
        ) : null}
      </div>
      <div className="split-pair">
        <Button variant="unstyled" type="button" className="split-btn good" aria-pressed={active === "running"} onClick={() => onToggle("running")} title={`Show only running ${label.toLowerCase()}`}>
          <span className="n tabular">{running}</span><span className="l"><Dot tone="good" />{COMPONENT_STATUS.running.label}</span>
        </Button>
        <Button variant="unstyled" type="button" className={`split-btn critical ${hasFailures ? "has-alerts" : ""}`} aria-pressed={active === "failed"} onClick={() => onToggle("failed")} title={`Show only failed ${label.toLowerCase()}`}>
          <span className="n tabular">{failed}</span><span className="l"><Dot tone="critical" />{COMPONENT_STATUS.failed.label}</span>
        </Button>
      </div>
      <div className="mcard-meter"><SegBar height={6} segments={[{ value: running, tone: "good", label: "running" }, { value: failed, tone: "critical", label: "failed" }]} /></div>
    </div>
  );
}
