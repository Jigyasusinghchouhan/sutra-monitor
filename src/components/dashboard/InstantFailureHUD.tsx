"use client";

import Link from "next/link";
import { useMemo } from "react";
import type { IncidentDto, ServerDto } from "@/lib/api-types";
import { ageFromIso } from "@/lib/ui-format";
import { HostingTag } from "@/components/Badges";
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconExternalLink,
  IconRefreshCw,
  IconTerminal,
} from "@/components/icons";

interface InstantFailureHUDProps {
  servers: ServerDto[] | null | undefined;
  incidents: IncidentDto[] | null | undefined;
  onRefresh?: () => void;
}

export type FailureItem = {
  id: string;
  kind: "incident" | "check" | "server" | "workload" | "resource";
  severity: "critical" | "warning";
  title: string;
  target?: string;
  serverName: string;
  serverId?: string;
  environment?: string;
  reason: string;
  since?: string | null;
  incidentId?: string;
};

export function InstantFailureHUD({ servers, incidents, onRefresh }: InstantFailureHUDProps) {
  const failures = useMemo<FailureItem[]>(() => {
    const list: FailureItem[] = [];
    const seenCheckIds = new Set<string>();

    // 1. Open Incidents (Top Priority)
    if (incidents) {
      for (const inc of incidents) {
        if (inc.status === "open") {
          list.push({
            id: `inc-${inc.id}`,
            kind: "incident",
            severity: inc.severity === "critical" ? "critical" : "warning",
            title: inc.title,
            target: inc.target,
            serverName: inc.serverName ?? "Cluster-wide",
            serverId: inc.serverId ?? undefined,
            environment: inc.environment ?? undefined,
            reason: inc.errorDetails ?? `${inc.type} on ${inc.target}`,
            since: inc.createdAt,
            incidentId: inc.id,
          });

          if (inc.checkId && inc.serverId) {
            seenCheckIds.add(`${inc.serverId}:${inc.checkId}`);
          }
        }
      }
    }

    // 2. Failing Checks on Servers (if not already captured by open incident)
    if (servers) {
      for (const s of servers) {
        if (s.failing && s.failing.length > 0) {
          for (const f of s.failing) {
            const key = `${s.id}:${f.checkId}`;
            if (!seenCheckIds.has(key)) {
              seenCheckIds.add(key);
              list.push({
                id: `check-${key}`,
                kind: "check",
                severity: "critical",
                title: f.name,
                target: f.name,
                serverName: s.name,
                serverId: s.id,
                environment: s.environment,
                reason: `${f.category.toUpperCase()} health check failing`,
                since: f.since,
              });
            }
          }
        }

        // 3. Unhealthy Servers / Offline Agents
        if (s.healthStatus === "unhealthy" || s.agentStatus === "offline") {
          const alreadyInList = list.some((item) => item.serverId === s.id && item.kind === "server");
          if (!alreadyInList) {
            list.push({
              id: `server-${s.id}`,
              kind: "server",
              severity: "critical",
              title: s.name,
              serverName: s.name,
              serverId: s.id,
              environment: s.environment,
              reason: s.healthReasons.join(" · ") || (s.agentStatus === "offline" ? "Agent is completely offline" : "Server degraded"),
              since: s.lastHealthCheckAt ?? s.lastHeartbeat,
            });
          }
        }

        // 4. Failing Workloads (Docker or Systemd counts)
        if (s.docker.failed > 0) {
          list.push({
            id: `docker-fail-${s.id}`,
            kind: "workload",
            severity: "critical",
            title: `${s.docker.failed} Container(s) Failed`,
            serverName: s.name,
            serverId: s.id,
            environment: s.environment,
            reason: `${s.docker.failed} container(s) exited with non-zero exit code or crashed`,
            since: s.lastHeartbeat,
          });
        }
        if (s.services.failed > 0) {
          list.push({
            id: `service-fail-${s.id}`,
            kind: "workload",
            severity: "critical",
            title: `${s.services.failed} Systemd Service(s) Failed`,
            serverName: s.name,
            serverId: s.id,
            environment: s.environment,
            reason: `${s.services.failed} systemd unit(s) in failed state`,
            since: s.lastHeartbeat,
          });
        }

        // 5. Critical Storage/Memory Exhaustion (>90%)
        const maxPressure = Math.max(s.cpuPercent ?? 0, s.memPercent ?? 0, s.diskPercent ?? 0);
        if (maxPressure >= 90) {
          const reasons: string[] = [];
          if ((s.cpuPercent ?? 0) >= 90) reasons.push(`CPU ${s.cpuPercent}%`);
          if ((s.memPercent ?? 0) >= 90) reasons.push(`RAM ${s.memPercent}%`);
          if ((s.diskPercent ?? 0) >= 90) reasons.push(`Disk ${s.diskPercent}% (Near Full)`);
          list.push({
            id: `pressure-${s.id}`,
            kind: "resource",
            severity: "critical",
            title: `Capacity Saturation: ${s.name}`,
            serverName: s.name,
            serverId: s.id,
            environment: s.environment,
            reason: reasons.join(" · "),
            since: s.lastHeartbeat,
          });
        }
      }
    }

    return list;
  }, [servers, incidents]);

  const isEmergency = failures.length > 0;

  // Ultra-compact, zero-whitespace state when all systems are healthy
  if (!isEmergency) {
    return (
      <section className="instant-failure-hud is-all-good" aria-label="Live fleet health summary">
        <div className="hud-good-row">
          <div className="hud-good-left">
            <span className="hud-good-beacon">
              <IconCheckCircle className="icon-svg" style={{ width: 14, height: 14, color: "var(--good-text)" }} />
              <span className="mono" style={{ fontWeight: 800 }}>ALL SYSTEMS OPERATIONAL</span>
            </span>
            <span className="hud-good-text">
              Zero failing checks &bull; 0 open incidents &bull; {servers?.length ?? 0} hosts healthy &bull; Automated probes active
            </span>
          </div>

          <div className="hud-good-right">
            <span className="mono hud-timestamp">Real-time telemetry stream active</span>
            {onRefresh && (
              <button type="button" onClick={onRefresh} className="hud-refresh-btn" title="Refresh fleet telemetry now">
                <IconRefreshCw className="icon-svg" style={{ width: 12, height: 12 }} />
                <span>Sync Now</span>
              </button>
            )}
          </div>
        </div>
      </section>
    );
  }

  // Active Emergency Alert Wall
  return (
    <section className="instant-failure-hud is-emergency" aria-label="Active Outages & Failure Command Deck">
      <div className="hud-emergency-header">
        <div className="hud-alert-badge">
          <span className="paged-ping" />
          <IconAlertTriangle className="icon-svg" style={{ width: 16, height: 16 }} />
          <span>INSTANT FAILURE COMMAND DECK &middot; {failures.length} {failures.length === 1 ? "OUTAGE DETECTED" : "OUTAGES DETECTED"}</span>
        </div>
        <p className="hud-alert-sub">
          Immediate zero-click visibility into every failing service, container, or server across the fleet.
        </p>
      </div>

      <div className="hud-failure-grid">
        {failures.map((item) => {
          return (
            <div key={item.id} className={`hud-fail-card sev-${item.severity}`}>
              <div className="hud-card-top">
                <div className="hud-card-title-group">
                  <span className={`hud-sev-tag ${item.severity}`}>
                    <span className="hud-dot" />
                    {item.severity.toUpperCase()}
                  </span>
                  <span className="hud-card-kind mono">{item.kind.toUpperCase()}</span>
                </div>

                {item.since && (
                  <span className="hud-card-age mono" title={item.since}>
                    Failing {ageFromIso(item.since)}
                  </span>
                )}
              </div>

              <div className="hud-card-body">
                <h3 className="hud-card-name truncate" title={item.title}>
                  {item.title}
                </h3>

                <div className="hud-card-server-row">
                  <span className="mono hud-server-tag">{item.serverName}</span>
                  {item.environment && <HostingTag value={item.environment} />}
                </div>

                <div className="hud-card-reason" title={item.reason}>
                  {item.reason}
                </div>
              </div>

              <div className="hud-card-actions">
                {item.serverId && (
                  <Link
                    href={`/servers/${item.serverId}?tab=logs`}
                    className="hud-btn-link"
                    title="View live container and service logs"
                  >
                    <IconTerminal className="icon-svg" style={{ width: 12, height: 12 }} />
                    <span>Logs</span>
                  </Link>
                )}

                {item.incidentId ? (
                  <Link
                    href={`/incidents/${item.incidentId}`}
                    className="hud-btn-link alert"
                    title="Open incident war room"
                  >
                    <span>Incident &rarr;</span>
                  </Link>
                ) : item.serverId ? (
                  <Link
                    href={`/servers/${item.serverId}`}
                    className="hud-btn-link"
                    title="Inspect host telemetry"
                  >
                    <IconExternalLink className="icon-svg" style={{ width: 12, height: 12 }} />
                    <span>Inspect</span>
                  </Link>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
