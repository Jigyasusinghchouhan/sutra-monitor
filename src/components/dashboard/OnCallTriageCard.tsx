"use client";

import Link from "next/link";
import { useState } from "react";
import type { IncidentDto, ServerDto } from "@/lib/api-types";
import { copyText, fmtDateTime } from "@/lib/ui-format";
import { Button } from "@/components/ui/button";
import { Meter } from "@/components/viz";
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconCopy,
  IconExternalLink,
  IconShield,
  IconZap,
} from "@/components/icons";

interface OnCallTriageCardProps {
  unhealthyServers: ServerDto[];
  openIncidents: IncidentDto[];
  failingChecksCount: number;
  totalChecksCount: number;
  uptimePct?: number | null;
}

export function OnCallTriageCard({
  unhealthyServers,
  openIncidents,
  failingChecksCount,
  totalChecksCount,
  uptimePct,
}: OnCallTriageCardProps) {
  const [copied, setCopied] = useState(false);
  const isEmergency = unhealthyServers.length > 0 || openIncidents.length > 0;
  const passingChecks = Math.max(0, totalChecksCount - failingChecksCount);
  const passRate = totalChecksCount > 0 ? (passingChecks / totalChecksCount) * 100 : 100;

  const handleCopyBrief = async () => {
    const lines = [
      `🚨 [Sutra Production Monitor] On-Call Incident Brief`,
      `Generated: ${fmtDateTime(new Date().toISOString())}`,
      `Fleet Status: ${isEmergency ? "DEGRADED" : "ALL SYSTEMS OPERATIONAL"}`,
      `Uptime: ${uptimePct != null ? `${uptimePct.toFixed(2)}%` : "N/A"} | Checks Passing: ${passingChecks}/${totalChecksCount} (${Math.round(passRate)}%)`,
      "",
    ];

    if (unhealthyServers.length > 0) {
      lines.push(`🔴 Unhealthy Servers (${unhealthyServers.length}):`);
      for (const s of unhealthyServers) {
        lines.push(`  • ${s.name} [${s.environment}] - ${s.healthReasons.join("; ") || "Unhealthy"}`);
      }
      lines.push("");
    }

    if (openIncidents.length > 0) {
      lines.push(`🔥 Open Incidents (${openIncidents.length}):`);
      for (const i of openIncidents) {
        lines.push(`  • [${i.severity.toUpperCase()}] ${i.title} (Target: ${i.target})`);
      }
      lines.push("");
    }

    if (!isEmergency) {
      lines.push("✅ No active incidents or unhealthy hosts currently reported.");
    }

    await copyText(lines.join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };

  return (
    <section className={`oncall-card ${isEmergency ? "is-emergency" : "is-healthy"}`} aria-label="On-call triage command card">
      <div className="oncall-head">
        <div className="oncall-status-wrapper">
          {isEmergency ? (
            <div className="oncall-beacon emergency">
              <span className="paged-ping" />
              <IconAlertTriangle className="icon-svg" style={{ width: 14, height: 14 }} />
              <span>ON-CALL ACTIVE &middot; {unhealthyServers.length} UNHEALTHY &middot; {openIncidents.length} INCIDENTS</span>
            </div>
          ) : (
            <div className="oncall-beacon healthy">
              <IconShield className="icon-svg" style={{ width: 14, height: 14 }} />
              <span>ON-CALL CLEAR &middot; ALL HOSTS &amp; SERVICES HEALTHY</span>
            </div>
          )}
          <span className="oncall-subtitle">
            {isEmergency
              ? "Triage critical outages and communicate with team using 1-click incident briefing."
              : "All automated heartbeat monitors and health probes passing normally."}
          </span>
        </div>

        <div className="oncall-actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleCopyBrief}
            className="oncall-btn-brief"
            title="Copy structured incident briefing in markdown to paste in Slack/PagerDuty"
          >
            <IconCopy className="icon-svg" style={{ width: 13, height: 13 }} />
            <span>{copied ? "Copied Briefing!" : "Copy Incident Brief"}</span>
          </Button>

          <Link href="/incidents" className="oncall-link-btn" title="View all open incidents">
            <span>Incidents</span>
            <IconExternalLink className="icon-svg" style={{ width: 12, height: 12 }} />
          </Link>
        </div>
      </div>

      <div className="oncall-metrics-grid">
        <div className="oncall-metric-item">
          <div className="oncall-metric-label">
            <span>Probe Health Ratio</span>
            <span className="tabular mono">{Math.round(passRate)}%</span>
          </div>
          <Meter value={passRate} thin label="Probe health ratio" />
          <span className="oncall-metric-sub">{passingChecks} of {totalChecksCount} checks passing</span>
        </div>

        <div className="oncall-metric-item">
          <div className="oncall-metric-label">
            <span>Unhealthy Hosts</span>
            <span className={`tabular mono ${unhealthyServers.length > 0 ? "tone-critical" : "tone-good"}`}>
              {unhealthyServers.length}
            </span>
          </div>
          <div className="oncall-pill-group">
            {unhealthyServers.length === 0 ? (
              <span className="oncall-pill good"><IconCheckCircle className="icon-svg" style={{ width: 10, height: 10 }} /> 0 failing hosts</span>
            ) : (
              unhealthyServers.map((s) => (
                <Link key={s.id} href={`/servers/${s.id}`} className="oncall-pill crit" title={s.healthReasons[0]}>
                  {s.name}
                </Link>
              ))
            )}
          </div>
        </div>

        <div className="oncall-metric-item">
          <div className="oncall-metric-label">
            <span>Triage Shortcuts</span>
          </div>
          <div className="oncall-shortcuts">
            <Link href="/configuration?tab=thresholds" className="shortcut-tag">
              <IconZap className="icon-svg" style={{ width: 11, height: 11 }} />
              <span>SLA Policies</span>
            </Link>
            <Link href="/configuration?tab=maintenance" className="shortcut-tag">
              <IconShield className="icon-svg" style={{ width: 11, height: 11 }} />
              <span>Maintenance</span>
            </Link>
            <Link href="/agents" className="shortcut-tag">
              <span>Agent Status</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
