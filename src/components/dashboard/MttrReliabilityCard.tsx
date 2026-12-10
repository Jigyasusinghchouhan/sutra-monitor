"use client";

import Link from "next/link";
import { useMemo } from "react";
import type { IncidentDto } from "@/lib/api-types";
import { Spark, Ring } from "@/components/viz";
import { IconZap } from "@/components/icons";

interface MttrReliabilityCardProps {
  incidents: IncidentDto[] | null | undefined;
}

function formatDuration(minutes: number): string {
  if (minutes < 1) return "< 1m";
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMins = Math.round(minutes % 60);
  return remainingMins > 0 ? `${hours}h ${remainingMins}m` : `${hours}h`;
}

export function MttrReliabilityCard({ incidents }: MttrReliabilityCardProps) {
  const stats = useMemo(() => {
    if (!incidents || incidents.length === 0) {
      return {
        mttrMinutes: null as number | null,
        autoResolveRatio: 0,
        resolved14dCount: 0,
        resolvedTotalCount: 0,
        totalIncidents: 0,
        openCount: 0,
        criticalCount: 0,
        dailyResolved: Array(14).fill(0),
        sevBreakdown: { critical: 0, warning: 0, info: 0 },
      };
    }

    // eslint-disable-next-line react-hooks/purity -- the 14-day window is relative to now; recomputed whenever incidents change
    const now = Date.now();
    const fourteenDaysAgo = now - 14 * 86400000;
    const resolved = incidents.filter((i) => i.status === "resolved" && i.resolvedAt);
    const resolvedRecent = resolved.filter((i) => new Date(i.resolvedAt!).getTime() >= fourteenDaysAgo);

    let totalDurationMinutes = 0;
    let autoResolvedCount = 0;
    const sevBreakdown = { critical: 0, warning: 0, info: 0 };

    resolved.forEach((inc) => {
      const created = new Date(inc.createdAt).getTime();
      const res = new Date(inc.resolvedAt!).getTime();
      const diffMins = Math.max(0, (res - created) / 60000);
      totalDurationMinutes += diffMins;

      if (inc.autoResolved || inc.resolutionType === "auto") {
        autoResolvedCount++;
      }

      if (inc.severity === "critical") sevBreakdown.critical++;
      else if (inc.severity === "warning") sevBreakdown.warning++;
      else sevBreakdown.info++;
    });

    const mttrMinutes = resolved.length > 0 ? totalDurationMinutes / resolved.length : null;
    const autoResolveRatio = resolved.length > 0 ? Math.round((autoResolvedCount / resolved.length) * 100) : 0;

    // Real daily resolved buckets (14 days)
    const dailyBuckets = Array(14).fill(0);
    resolvedRecent.forEach((inc) => {
      const dayOffset = Math.floor((now - new Date(inc.resolvedAt!).getTime()) / 86400000);
      if (dayOffset >= 0 && dayOffset < 14) {
        dailyBuckets[13 - dayOffset]++;
      }
    });

    const openIncidents = incidents.filter((i) => i.status === "open");
    const openCount = openIncidents.length;
    const criticalCount = openIncidents.filter((i) => i.severity === "critical").length;

    return {
      mttrMinutes,
      autoResolveRatio,
      resolved14dCount: resolvedRecent.length,
      resolvedTotalCount: resolved.length,
      totalIncidents: incidents.length,
      openCount,
      criticalCount,
      dailyResolved: dailyBuckets,
      sevBreakdown,
    };
  }, [incidents]);

  const loadStatus = stats.criticalCount > 0 ? "critical" : stats.openCount > 2 ? "warning" : "good";
  const loadLabel = stats.criticalCount > 0 ? "Critical Incident Active" : stats.openCount > 0 ? "Active Triage" : "All Clear";

  return (
    <section className="mttr-card" aria-label="Incident reliability and MTTR metrics">
      <div className="mttr-head">
        <div className="mttr-title-wrap">
          <div className="mttr-title-row">
            <span className="mttr-title">Reliability & MTTR Incident Velocity</span>
            <span className={`mttr-badge ${loadStatus}`}>
              <span className={`dot-pulse ${loadStatus}`} />
              {loadLabel}
            </span>
          </div>
          <p className="mttr-sub">
            Real mean time to resolve (MTTR), self-healing automation ratio, and 14-day velocity from {stats.totalIncidents} recorded incidents.
          </p>
        </div>

        <div className="mttr-actions">
          <Link href="/incidents?status=resolved" className="mttr-link-btn">
            Resolved Incidents ({stats.resolvedTotalCount}) &rarr;
          </Link>
        </div>
      </div>

      <div className="mttr-grid">
        {/* Metric 1: MTTR */}
        <div className="mttr-metric-box">
          <div className="mttr-box-header">
            <span className="mttr-box-label">Mean Time to Resolve (MTTR)</span>
            <span className="mono mttr-tag-good">Real History</span>
          </div>
          <div className="mttr-box-val-row">
            <span className="mttr-stat-val tabular mono">
              {stats.mttrMinutes != null ? formatDuration(stats.mttrMinutes) : "–"}
            </span>
            <span className="mttr-stat-sub">across {stats.resolvedTotalCount} resolved</span>
          </div>
          <p className="mttr-box-desc">Actual elapsed duration from incident creation to resolution timestamp</p>
        </div>

        {/* Metric 2: Open vs Total */}
        <div className="mttr-metric-box">
          <div className="mttr-box-header">
            <span className="mttr-box-label">Active vs Resolved</span>
            <span className={`mono ${stats.openCount > 0 ? "mttr-tag-critical" : "mttr-tag-good"}`}>
              {stats.openCount} Open
            </span>
          </div>
          <div className="mttr-box-val-row">
            <span className="mttr-stat-val tabular mono">{stats.resolved14dCount}</span>
            <span className="mttr-stat-sub">resolved in last 14d</span>
          </div>
          <p className="mttr-box-desc">{stats.criticalCount} critical incidents currently requiring intervention</p>
        </div>

        {/* Metric 3: Self-Healing Automation Ratio */}
        <div className="mttr-metric-box ring-box">
          <div className="mttr-box-header">
            <span className="mttr-box-label">Self-Healing Ratio</span>
            <IconZap className="icon-svg" style={{ width: 14, height: 14, color: "var(--accent)" }} />
          </div>
          <div className="mttr-ring-content">
            <Ring value={stats.autoResolveRatio} tone={stats.autoResolveRatio >= 50 ? "good" : "warning"} size={48} stroke={5}>
              <span className="mono" style={{ fontSize: 11, fontWeight: 700 }}>
                {stats.autoResolveRatio}%
              </span>
            </Ring>
            <div className="mttr-ring-labels">
              <span className="mttr-ring-hl">Auto-remediation</span>
              <span className="mttr-ring-sub">Resolved automatically by passing check</span>
            </div>
          </div>
        </div>

        {/* Metric 4: 14d Daily Resolution Velocity Sparkline */}
        <div className="mttr-metric-box spark-box">
          <div className="mttr-box-header">
            <span className="mttr-box-label">14d Daily Incident Cleared</span>
            <span className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>
              {stats.resolved14dCount} total
            </span>
          </div>
          <div className="mttr-spark-wrap">
            <Spark values={stats.dailyResolved} tone="good" height={36} />
          </div>
          <div className="mttr-spark-footer">
            <span>14 days ago</span>
            <span>Today ({stats.dailyResolved[stats.dailyResolved.length - 1]} cleared)</span>
          </div>
        </div>
      </div>
    </section>
  );
}
