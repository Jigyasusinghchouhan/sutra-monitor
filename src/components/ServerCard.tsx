"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { ServerDto } from "@/lib/api-types";
import { AGENT_STATUS, HEALTH_STATUS, heartbeatAgeLabel } from "@/lib/status";
import { pct, sumCounts } from "@/lib/ui-format";
import { HostingTag } from "./Badges";
import { OsBadge } from "./OsBadge";
import { NotificationsPausedBadge } from "./NotificationsPausedBadge";
import { HealthPopover } from "./HealthIndicator";
import { Dot, Meter } from "./viz";
import { IconAlertTriangle, IconBox, IconCheckCircle, IconCpu, IconDatabase, IconHardDrive, IconTerminal } from "./icons";

function Res({ label, v, icon }: { label: string; v: number | null; icon: React.ReactNode }) {
  const tone = v == null ? "" : v >= 90 ? "crit" : v >= 80 ? "warn" : "ok";
  return (
    <div className={`res res-${tone}`} title={`${label} usage: ${v != null ? `${Math.round(v)}%` : "No data"}`}>
      <span className="res-header">
        {icon}
        <span className="res-label">{label}</span>
      </span>
      <div className="res-meter-wrap">
        <Meter value={v} thin label={label} />
      </div>
      <span className={`res-val mono ${tone}`}>{pct(v)}</span>
    </div>
  );
}

function CountChip({ icon, label, running, failed }: { icon: React.ReactNode; label: string; running: number; failed: number }) {
  return (
    <span className={`count-pair ${failed > 0 ? "has-failures" : ""}`} title={`${label}: ${running} running, ${failed} failed`}>
      {icon}
      <span className="cp-label">{label}</span>
      <span className="cp-run tabular" title={`${running} running`}>{running}</span>
      {failed > 0 ? (
        <span className="cp-fail-alert tabular" title={`${failed} failed`}>
          <span className="fail-dot" />
          {failed} fail
        </span>
      ) : (
        <span className="cp-fail-zero tabular" title="0 failed">0</span>
      )}
    </span>
  );
}

/** One server as a scannable card: health, why, resources, workload counts and heartbeat. Unhealthy cards carry a red accent and pulse. */
export function ServerCard({ server: r, actions }: { server: ServerDto; actions?: ReactNode }) {
  const svc = sumCounts(r.services, r.processes);
  const agent = AGENT_STATUS[r.agentStatus];
  const isUnhealthy = r.healthStatus === "unhealthy";
  const isHealthy = r.healthStatus === "healthy";

  return (
    <HealthPopover server={r} className="srv-wrap" block>
      <Link
        href={`/servers/${r.id}`}
        className={`srv-card srv-${r.healthStatus}`}
        aria-label={`${r.name}, ${HEALTH_STATUS[r.healthStatus].label}`}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest(".srv-card-actions, button, [role='menuitem']")) {
            e.preventDefault();
          }
        }}
      >
        <span className="srv-head">
          <span className={`health-dot ${r.healthStatus}`} aria-hidden="true" />
          <span className="srv-name" title={r.name}>{r.name}</span>
          <HostingTag value={r.environment} /><OsBadge value={r.osFamily} />
          <NotificationsPausedBadge schedule={r.notificationSchedule} compact />
          {isUnhealthy && (
            <span className="srv-paged-beacon" title="Alert: Server requires attention">
              <span className="paged-ping" />
              <IconAlertTriangle className="icon-svg" style={{ width: 11, height: 11 }} />
              <span>ALERT</span>
            </span>
          )}
          {isHealthy && (
            <span className="srv-healthy-badge">
              <IconCheckCircle className="icon-svg" style={{ width: 11, height: 11 }} />
              <span>HEALTHY</span>
            </span>
          )}
          {/* Inline (not an overlay), so it never covers card content; the wrapper stops clicks reaching the card Link. */}
          {actions && <span className="srv-card-actions" onClick={(e) => { e.stopPropagation(); }}>{actions}</span>}
        </span>
        <span className="srv-sub">
          <span className="mono truncate">{r.hostLabel}</span>
          <span className="srv-agent"><Dot tone={agent.tone} />{agent.label}</span>
        </span>

        {isUnhealthy ? (
          <div className="srv-alert-callout">
            <IconAlertTriangle className="icon-svg srv-alert-icon" />
            <div className="srv-alert-content">
              <span className="srv-alert-title">{r.healthReasons[0] ?? "Unhealthy"}</span>
              {r.healthReasons.length > 1 && (
                <span className="srv-alert-extra">+{r.healthReasons.length - 1} more failing checks</span>
              )}
            </div>
          </div>
        ) : (
          <div className={`srv-reason ${r.healthStatus}`}>
            {isHealthy ? "All active components & checks passing" : "Waiting for the first heartbeat"}
          </div>
        )}

        <span className="srv-res">
          <Res label="CPU" v={r.cpuPercent} icon={<IconCpu className="icon-svg res-icon" />} />
          <Res label="Mem" v={r.memPercent} icon={<IconDatabase className="icon-svg res-icon" />} />
          <Res label="Disk" v={r.diskPercent} icon={<IconHardDrive className="icon-svg res-icon" />} />
        </span>
        <span className="srv-foot">
          <span className="srv-counts">
            <CountChip icon={<IconBox className="icon-svg" />} label="Docker" running={r.docker.running} failed={r.docker.failed} />
            <CountChip icon={<IconTerminal className="icon-svg" />} label="Services" running={svc.running} failed={svc.failed} />
          </span>
          <span className="srv-hb mono" title="Last heartbeat">{heartbeatAgeLabel(r.heartbeatAgeSec)}</span>
        </span>
      </Link>
    </HealthPopover>
  );
}
