"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { ServerDto } from "@/lib/api-types";
import { sumCounts } from "@/lib/ui-format";
import { Ring, SegBar } from "@/components/viz";
import { IconBox, IconCheckCircle, IconTerminal } from "@/components/icons";

interface FleetWorkloadCardProps {
  servers: ServerDto[] | null | undefined;
}

type TabType = "all" | "docker" | "services" | "failing";

export function FleetWorkloadCard({ servers }: FleetWorkloadCardProps) {
  const [tab, setTab] = useState<TabType>("all");

  const stats = useMemo(() => {
    if (!servers || servers.length === 0) {
      return { totalRunning: 0, totalFailed: 0, dockerRunning: 0, dockerFailed: 0, svcRunning: 0, svcFailed: 0, pct: 100 };
    }

    let dockerRunning = 0;
    let dockerFailed = 0;
    let svcRunning = 0;
    let svcFailed = 0;

    for (const s of servers) {
      dockerRunning += s.docker.running;
      dockerFailed += s.docker.failed;
      const svc = sumCounts(s.services, s.processes);
      svcRunning += svc.running;
      svcFailed += svc.failed;
    }

    const totalRunning = dockerRunning + svcRunning;
    const totalFailed = dockerFailed + svcFailed;
    const total = totalRunning + totalFailed;
    const pct = total > 0 ? Math.round((totalRunning / total) * 100) : 100;

    return { totalRunning, totalFailed, dockerRunning, dockerFailed, svcRunning, svcFailed, pct };
  }, [servers]);

  const tone = stats.totalFailed > 0 ? "critical" : "good";

  const filteredServers = useMemo(() => {
    if (!servers) return [];
    if (tab === "docker") {
      return servers.filter((s) => s.docker.running > 0 || s.docker.failed > 0);
    }
    if (tab === "services") {
      return servers.filter((s) => {
        const svc = sumCounts(s.services, s.processes);
        return svc.running > 0 || svc.failed > 0;
      });
    }
    if (tab === "failing") {
      return servers.filter((s) => {
        const svc = sumCounts(s.services, s.processes);
        return s.docker.failed > 0 || svc.failed > 0;
      });
    }
    return servers;
  }, [servers, tab]);

  if (!servers || servers.length === 0) return null;

  return (
    <section className="fleet-workload-card" aria-label="Fleet Workloads & Service Mesh">
      <div className="fw-head">
        <div className="fw-title-wrap">
          <div className="fw-title-row">
            <span className="fw-title">Workloads &amp; Service Mesh</span>
            <span className={`fw-health-badge ${stats.totalFailed > 0 ? "critical" : "good"}`}>
              {stats.totalFailed > 0 ? `${stats.totalFailed} WORKLOADS FAILING` : "100% OPERATIONAL"}
            </span>
          </div>
          <span className="fw-sub">
            Monitoring {stats.totalRunning + stats.totalFailed} containers &amp; system services across {servers.length} hosts.
          </span>
        </div>

        <div className="fw-tabs">
          <button
            type="button"
            className={`fw-tab ${tab === "all" ? "active" : ""}`}
            onClick={() => setTab("all")}
          >
            All ({stats.totalRunning + stats.totalFailed})
          </button>
          <button
            type="button"
            className={`fw-tab ${tab === "docker" ? "active" : ""}`}
            onClick={() => setTab("docker")}
          >
            Docker ({stats.dockerRunning + stats.dockerFailed})
          </button>
          <button
            type="button"
            className={`fw-tab ${tab === "services" ? "active" : ""}`}
            onClick={() => setTab("services")}
          >
            Services ({stats.svcRunning + stats.svcFailed})
          </button>
          <button
            type="button"
            className={`fw-tab failing ${tab === "failing" ? "active" : ""}`}
            onClick={() => setTab("failing")}
          >
            Failing ({stats.totalFailed})
          </button>
        </div>
      </div>

      <div className="fw-body">
        <div className="fw-summary-ring">
          <Ring value={stats.pct} tone={tone} size={84} stroke={9}>
            <strong className="tabular" style={{ fontSize: 18 }}>{stats.pct}%</strong>
          </Ring>
          <div className="fw-ring-stats">
            <div className="fw-ring-row">
              <span className="fw-dot good" />
              <span className="fw-ring-label">Running</span>
              <strong className="tabular">{stats.totalRunning}</strong>
            </div>
            <div className="fw-ring-row">
              <span className={`fw-dot ${stats.totalFailed > 0 ? "critical" : "neutral"}`} />
              <span className="fw-ring-label">Failed</span>
              <strong className={`tabular ${stats.totalFailed > 0 ? "tone-critical" : ""}`}>
                {stats.totalFailed}
              </strong>
            </div>
            <div className="fw-ring-meter">
              <SegBar
                height={6}
                segments={[
                  { value: stats.totalRunning, tone: "good", label: "Running" },
                  { value: stats.totalFailed, tone: "critical", label: "Failed" },
                ]}
              />
            </div>
          </div>
        </div>

        <div className="fw-servers-list">
          {filteredServers.length === 0 ? (
            <div className="fw-empty">
              <IconCheckCircle className="icon-svg" style={{ color: "var(--good-text)", width: 18, height: 18 }} />
              <span>No workloads matching filter. All processes passing.</span>
            </div>
          ) : (
            filteredServers.map((s) => {
              const svc = sumCounts(s.services, s.processes);
              const showDocker = tab === "all" || tab === "docker" || (tab === "failing" && s.docker.failed > 0);
              const showSvc = tab === "all" || tab === "services" || (tab === "failing" && svc.failed > 0);

              return (
                <div key={s.id} className="fw-server-row">
                  <Link href={`/servers/${s.id}`} className="fw-server-name">
                    <span className={`health-dot ${s.healthStatus}`} />
                    <span className="mono truncate">{s.name}</span>
                  </Link>

                  <div className="fw-chips">
                    {showDocker && (
                      <Link
                        href={`/servers/${s.id}?tab=docker`}
                        className={`fw-chip ${s.docker.failed > 0 ? "is-failing" : ""}`}
                        title={`${s.name} Docker: ${s.docker.running} running, ${s.docker.failed} failed`}
                      >
                        <IconBox className="icon-svg" style={{ width: 12, height: 12 }} />
                        <span className="fw-chip-label">Docker:</span>
                        <span className="fw-chip-run tabular">{s.docker.running}</span>
                        {s.docker.failed > 0 ? (
                          <span className="fw-chip-fail tabular">{s.docker.failed} fail</span>
                        ) : null}
                      </Link>
                    )}

                    {showSvc && (
                      <Link
                        href={`/servers/${s.id}?tab=services`}
                        className={`fw-chip ${svc.failed > 0 ? "is-failing" : ""}`}
                        title={`${s.name} Services: ${svc.running} running, ${svc.failed} failed`}
                      >
                        <IconTerminal className="icon-svg" style={{ width: 12, height: 12 }} />
                        <span className="fw-chip-label">Services:</span>
                        <span className="fw-chip-run tabular">{svc.running}</span>
                        {svc.failed > 0 ? (
                          <span className="fw-chip-fail tabular">{svc.failed} fail</span>
                        ) : null}
                      </Link>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
