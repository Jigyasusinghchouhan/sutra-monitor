"use client";

import Link from "next/link";
import { useMemo } from "react";
import type { UptimeOverview } from "@/lib/api-client";
import { Spark } from "@/components/viz";
import { IconCheckCircle, IconAlertTriangle } from "@/components/icons";

interface SyntheticLatencyRadarCardProps {
  uptime: UptimeOverview | null | undefined;
}

export function SyntheticLatencyRadarCard({ uptime }: SyntheticLatencyRadarCardProps) {
  const analytics = useMemo(() => {
    const checks = uptime?.checks ?? [];
    const target = uptime?.targetPct ?? 99.9;

    let totalUptimeSum = 0;
    let countedChecks = 0;
    let passingCount = 0;
    let failingCount = 0;
    let slaMetCount = 0;

    const byType: Record<string, { count: number; passing: number; avgUptime: number }> = {};

    checks.forEach((c) => {
      const type = c.checkType || "other";
      if (!byType[type]) byType[type] = { count: 0, passing: 0, avgUptime: 0 };
      byType[type].count++;

      const isOk = c.uptimePct == null || c.uptimePct >= 99;
      if (isOk) {
        passingCount++;
        byType[type].passing++;
      } else if (c.uptimePct != null && c.uptimePct < target) {
        failingCount++;
      }

      if (c.uptimePct != null) {
        totalUptimeSum += c.uptimePct;
        countedChecks++;
        if (c.uptimePct >= target) slaMetCount++;
      }
    });

    // Compute average uptime per check type
    Object.keys(byType).forEach((k) => {
      const typeChecks = checks.filter((c) => (c.checkType || "other") === k && c.uptimePct != null);
      if (typeChecks.length > 0) {
        const sum = typeChecks.reduce((a, b) => a + (b.uptimePct ?? 0), 0);
        byType[k].avgUptime = sum / typeChecks.length;
      }
    });

    // Lowest uptime checks
    const lowestChecks = [...checks]
      .filter((c) => c.uptimePct != null)
      .sort((a, b) => (a.uptimePct ?? 0) - (b.uptimePct ?? 0))
      .slice(0, 4);

    const overallAvgUptime = countedChecks > 0 ? totalUptimeSum / countedChecks : uptime?.fleetUptimePct ?? 100;

    return {
      totalChecks: checks.length,
      passingCount,
      failingCount,
      slaMetCount,
      slaRiskCount: checks.length - slaMetCount,
      overallAvgUptime,
      byType,
      lowestChecks,
      targetPct: target,
    };
  }, [uptime]);

  const allMet = analytics.failingCount === 0 && analytics.overallAvgUptime >= analytics.targetPct;

  return (
    <section className="latency-radar-card" aria-label="Synthetic probe radar and SLA telemetry">
      <div className="lr-head">
        <div className="lr-title-wrap">
          <div className="lr-title-row">
            <span className="lr-title">Synthetic Probe Health & SLA Compliance Radar</span>
            <span className={`lr-status-pill ${allMet ? "good" : "warning"}`}>
              {allMet ? (
                <IconCheckCircle className="icon-svg" style={{ width: 12, height: 12 }} />
              ) : (
                <IconAlertTriangle className="icon-svg" style={{ width: 12, height: 12 }} />
              )}
              {allMet ? "Fleet SLA Met" : `${analytics.failingCount} Checks Failing`}
            </span>
          </div>
          <p className="lr-sub">
            Real telemetry across {analytics.totalChecks} active probes reporting into PostgreSQL rollups.
          </p>
        </div>

        <div className="lr-actions">
          <Link href="/uptime" className="lr-link-btn">
            View All ({analytics.totalChecks}) Checks &rarr;
          </Link>
        </div>
      </div>

      <div className="lr-grid">
        {/* Panel 1: SLA Compliance */}
        <div className="lr-panel">
          <div className="lr-panel-header-row">
            <span className="lr-panel-label">Real Fleet SLA Status</span>
            <span className="mono lr-ssl-safe-badge">Target: {analytics.targetPct}%</span>
          </div>
          <div className="lr-percentiles-row">
            <div className="lr-p-tile">
              <span className="lr-p-name">Fleet Uptime</span>
              <span className={`mono lr-p-val ${analytics.overallAvgUptime >= analytics.targetPct ? "good" : "warning"}`}>
                {analytics.overallAvgUptime.toFixed(2)}%
              </span>
              <span className="lr-p-meta">30-day rollup</span>
            </div>
            <div className="lr-p-tile">
              <span className="lr-p-name">Passing Checks</span>
              <span className="mono lr-p-val good">{analytics.passingCount}</span>
              <span className="lr-p-meta">of {analytics.totalChecks} checks</span>
            </div>
            <div className="lr-p-tile">
              <span className="lr-p-name">SLA Compliant</span>
              <span className="mono lr-p-val good">{analytics.slaMetCount}</span>
              <span className="lr-p-meta">&ge; {analytics.targetPct}% uptime</span>
            </div>
          </div>
        </div>

        {/* Panel 2: Probe Category Health Breakdown */}
        <div className="lr-panel">
          <span className="lr-panel-label">Real Probes by Category</span>
          <div className="lr-ssl-tiers">
            {Object.keys(analytics.byType).length === 0 ? (
              <div className="ci-empty">No checks reporting yet.</div>
            ) : (
              Object.entries(analytics.byType).map(([type, data]) => {
                const isGood = data.passing === data.count;
                return (
                  <div key={type} className="lr-ssl-tier">
                    <span className={`lr-tier-dot ${isGood ? "good" : "warning"}`} />
                    <span className="lr-tier-text mono">{type.replace("_", " ").toUpperCase()}</span>
                    <span className="mono lr-tier-count">
                      {data.passing}/{data.count} ({data.avgUptime > 0 ? `${data.avgUptime.toFixed(1)}%` : "N/A"})
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Panel 3: Lowest Availability Checks Needing Attention */}
        <div className="lr-panel">
          <span className="lr-panel-label">Lowest Availability Checks</span>
          <div className="lr-regions-list">
            {analytics.lowestChecks.length === 0 ? (
              <div className="ci-empty">No check data yet.</div>
            ) : (
              analytics.lowestChecks.map((c) => {
                const isBelowSla = (c.uptimePct ?? 100) < analytics.targetPct;
                const cleanHist = (c.history ?? []).filter((v): v is number => v != null);
                return (
                  <div key={c.id} className="lr-region-row">
                    <div className="lr-region-info truncate">
                      <span className="lr-region-name truncate">{c.name}</span>
                    </div>
                    <div className="lr-region-stats">
                      {cleanHist.length > 1 && (
                        <div style={{ width: 45, height: 16 }}>
                          <Spark values={cleanHist} tone={isBelowSla ? "warning" : "good"} height={16} dot={false} fill={false} />
                        </div>
                      )}
                      <span className={`mono lr-reg-uptime ${isBelowSla ? "warning" : "good"}`}>
                        {c.uptimePct != null ? `${c.uptimePct.toFixed(1)}%` : "N/A"}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
