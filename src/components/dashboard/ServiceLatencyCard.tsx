"use client";

import Link from "next/link";
import type { UptimeOverview } from "@/lib/api-client";
import { Spark } from "@/components/viz";
import { IconCheckCircle, IconGlobe } from "@/components/icons";

interface ServiceLatencyCardProps {
  uptime: UptimeOverview | null | undefined;
}

export function ServiceLatencyCard({ uptime }: ServiceLatencyCardProps) {
  if (!uptime || !uptime.checks || uptime.checks.length === 0) return null;

  return (
    <section className="service-latency-card" aria-label="Synthetic uptime & endpoint health">
      <div className="sl-head">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <IconGlobe className="icon-svg" style={{ color: "var(--accent)", width: 15, height: 15 }} />
            <span className="sl-title">Synthetic Probes &amp; Service SLA</span>
          </div>
          <span className="sl-sub">
            Continuous health checks with 30-day availability history.
          </span>
        </div>
        <div className="sl-target-badge">
          <span>Target SLA:</span>
          <strong>{uptime.targetPct}%</strong>
        </div>
      </div>

      <div className="sl-grid">
        {uptime.checks.slice(0, 4).map((check) => {
          const validHistory = check.history.filter((v): v is number => v !== null);
          const currentUptime = check.uptimePct ?? (validHistory.length > 0 ? validHistory[validHistory.length - 1] : 100);
          const isGood = currentUptime >= uptime.targetPct;
          const tone = isGood ? "good" : currentUptime >= 95 ? "warning" : "critical";

          return (
            <div key={check.id} className="sl-item">
              <div className="sl-item-head">
                <span className="sl-item-name truncate" title={check.name}>
                  {check.name}
                </span>
                <span className={`sl-item-pct tabular mono tone-${tone}`}>
                  {currentUptime != null ? `${currentUptime.toFixed(1)}%` : "–"}
                </span>
              </div>

              <div className="sl-item-meta">
                <span>{check.serverName ?? "Global probe"}</span>
                <span className="sl-check-type mono">{check.checkType.replace(/_/g, " ")}</span>
              </div>

              <div className="sl-item-spark">
                {validHistory.length > 1 ? (
                  <Spark values={validHistory} tone={tone} height={24} min={Math.min(...validHistory, 90)} max={100} dot={false} />
                ) : (
                  <div className="sl-spark-placeholder">
                    <IconCheckCircle className="icon-svg" style={{ color: "var(--good-text)", width: 11, height: 11 }} />
                    <span>Passing 100%</span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="sl-foot">
        <span>Monitored across global endpoints</span>
        <Link href="/configuration?tab=checks" className="link-quiet">
          Configure probe SLAs &rarr;
        </Link>
      </div>
    </section>
  );
}
