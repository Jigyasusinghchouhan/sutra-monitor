/* eslint-disable react-hooks/immutability -- local accumulators inside useMemo; they never escape the callback */
"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { ServerDto } from "@/lib/api-types";
import { HostingTag } from "@/components/Badges";
import { Meter } from "@/components/viz";
import { IconAlertTriangle, IconCheckCircle, IconServer } from "@/components/icons";

interface FleetSaturationCardProps {
  servers: ServerDto[] | null | undefined;
}

export function FleetSaturationCard({ servers }: FleetSaturationCardProps) {
  const [filter, setFilter] = useState<"all" | "stressed" | "aws" | "onprem">("all");

  const analytics = useMemo(() => {
    if (!servers || servers.length === 0) {
      return {
        avgCpu: null as number | null,
        avgMem: null as number | null,
        avgDisk: null as number | null,
        countCpu: 0,
        countMem: 0,
        countDisk: 0,
        peakHost: null,
        diskAlertHosts: [],
        nodesWithMetrics: [],
        totalServers: 0,
      };
    }

    let sumCpu = 0, countCpu = 0;
    let sumMem = 0, countMem = 0;
    let sumDisk = 0, countDisk = 0;

    const diskAlerts: Array<{ server: ServerDto; diskPercent: number }> = [];

    const nodes = servers.map((s) => {
      const cpu = s.cpuPercent ?? 0;
      const mem = s.memPercent ?? 0;
      const disk = s.diskPercent ?? 0;
      const maxVal = Math.max(cpu, mem, disk);

      if (s.cpuPercent != null) { sumCpu += s.cpuPercent; countCpu++; }
      if (s.memPercent != null) { sumMem += s.memPercent; countMem++; }
      if (s.diskPercent != null) {
        sumDisk += s.diskPercent;
        countDisk++;
        if (s.diskPercent >= 80) {
          diskAlerts.push({ server: s, diskPercent: s.diskPercent });
        }
      }

      return {
        server: s,
        cpu: s.cpuPercent,
        mem: s.memPercent,
        disk: s.diskPercent,
        maxStress: maxVal,
        isStressed: maxVal >= 75,
      };
    });

    // Sort by highest stress first
    nodes.sort((a, b) => b.maxStress - a.maxStress);

    return {
      avgCpu: countCpu > 0 ? Math.round(sumCpu / countCpu) : null,
      avgMem: countMem > 0 ? Math.round(sumMem / countMem) : null,
      avgDisk: countDisk > 0 ? Math.round(sumDisk / countDisk) : null,
      countCpu,
      countMem,
      countDisk,
      peakHost: nodes[0] ?? null,
      diskAlertHosts: diskAlerts,
      nodesWithMetrics: nodes,
      totalServers: servers.length,
    };
  }, [servers]);

  const filteredNodes = useMemo(() => {
    return analytics.nodesWithMetrics.filter((n) => {
      if (filter === "stressed") return n.isStressed;
      if (filter === "aws") return n.server.environment === "aws";
      if (filter === "onprem") return n.server.environment === "on_prem" || (n.server.environment as string) === "onprem";
      return true;
    }).slice(0, 6);
  }, [analytics.nodesWithMetrics, filter]);

  const hasDiskAlerts = analytics.diskAlertHosts.length > 0;

  return (
    <section className="fleet-saturation-card" aria-label="Fleet resource capacity and saturation heatmap">
      <div className="fs-head">
        <div className="fs-title-wrap">
          <div className="fs-title-row">
            <span className="fs-title">Fleet Resource Saturation & Capacity Headroom</span>
            {hasDiskAlerts ? (
              <span className="fs-status-tag critical">
                <IconAlertTriangle className="icon-svg" style={{ width: 12, height: 12 }} />
                {analytics.diskAlertHosts.length} {analytics.diskAlertHosts.length === 1 ? "Host" : "Hosts"} Disk &gt; 80%
              </span>
            ) : (
              <span className="fs-status-tag good">
                <IconCheckCircle className="icon-svg" style={{ width: 12, height: 12 }} />
                Healthy Headroom
              </span>
            )}
          </div>
          <p className="fs-sub">
            Real CPU, RAM, and root storage telemetry across {analytics.totalServers} registered hosts.
          </p>
        </div>

        <div className="fs-tabs">
          <button
            type="button"
            className={`fs-tab ${filter === "all" ? "active" : ""}`}
            onClick={() => setFilter("all")}
          >
            All Nodes
          </button>
          <button
            type="button"
            className={`fs-tab ${filter === "stressed" ? "active" : ""}`}
            onClick={() => setFilter("stressed")}
          >
            High Pressure (&gt;75%)
          </button>
          <button
            type="button"
            className={`fs-tab ${filter === "aws" ? "active" : ""}`}
            onClick={() => setFilter("aws")}
          >
            AWS
          </button>
          <button
            type="button"
            className={`fs-tab ${filter === "onprem" ? "active" : ""}`}
            onClick={() => setFilter("onprem")}
          >
            On-Prem
          </button>
        </div>
      </div>

      <div className="fs-body">
        {/* Fleet Average Saturation Gauges */}
        <div className="fs-gauges-panel">
          <span className="fs-panel-title">Fleet Aggregate Usage</span>

          <div className="fs-gauge-item">
            <div className="fs-gauge-label-row">
              <span className="fs-gauge-name">CPU Load</span>
              <span className="mono fs-gauge-val">
                {analytics.avgCpu != null ? `${analytics.avgCpu}%` : "–"}
              </span>
            </div>
            <Meter value={analytics.avgCpu} warn={75} crit={90} label="Average CPU" />
            <span className="fs-gauge-meta">
              {analytics.countCpu > 0 ? `${analytics.countCpu} of ${analytics.totalServers} reporting` : "No CPU data"}
            </span>
          </div>

          <div className="fs-gauge-item">
            <div className="fs-gauge-label-row">
              <span className="fs-gauge-name">Memory Allocation</span>
              <span className="mono fs-gauge-val">
                {analytics.avgMem != null ? `${analytics.avgMem}%` : "–"}
              </span>
            </div>
            <Meter value={analytics.avgMem} warn={80} crit={92} label="Average Memory" />
            <span className="fs-gauge-meta">
              {analytics.countMem > 0 ? `${analytics.countMem} of ${analytics.totalServers} reporting` : "No RAM data"}
            </span>
          </div>

          <div className="fs-gauge-item">
            <div className="fs-gauge-label-row">
              <span className="fs-gauge-name">Root Volume Storage</span>
              <span className="mono fs-gauge-val">
                {analytics.avgDisk != null ? `${analytics.avgDisk}%` : "–"}
              </span>
            </div>
            <Meter value={analytics.avgDisk} warn={80} crit={90} label="Average Disk" />
            <span className="fs-gauge-meta">
              {analytics.countDisk > 0 ? `${analytics.countDisk} of ${analytics.totalServers} reporting` : "No storage data"}
            </span>
          </div>
        </div>

        {/* Hot Nodes Ranking Matrix */}
        <div className="fs-nodes-panel">
          <div className="fs-nodes-header">
            <span className="fs-panel-title">Top Stressed Nodes</span>
            <Link href="/servers" className="link-quiet" style={{ fontSize: 11 }}>
              Full fleet metrics &rarr;
            </Link>
          </div>

          {filteredNodes.length === 0 ? (
            <div className="fs-empty">No nodes match the selected filter criteria.</div>
          ) : (
            <div className="fs-node-list">
              {filteredNodes.map(({ server, cpu, mem, disk, maxStress }) => {
                const isCrit = maxStress >= 90;
                const isWarn = maxStress >= 75;
                return (
                  <Link key={server.id} href={`/servers/${server.id}`} className="fs-node-row">
                    <div className="fs-node-info">
                      <IconServer className="icon-svg" style={{ width: 14, height: 14, color: "var(--text-faint)" }} />
                      <span className="mono fs-node-name truncate">{server.name}</span>
                      <HostingTag value={server.environment} />
                    </div>

                    <div className="fs-node-meters">
                      <div className="fs-node-metric" title={`CPU: ${cpu ?? 0}%`}>
                        <span className="fs-metric-tag">CPU</span>
                        <Meter value={cpu} thin />
                        <span className="mono fs-metric-num">{cpu != null ? `${Math.round(cpu)}%` : "–"}</span>
                      </div>
                      <div className="fs-node-metric" title={`RAM: ${mem ?? 0}%`}>
                        <span className="fs-metric-tag">RAM</span>
                        <Meter value={mem} thin />
                        <span className="mono fs-metric-num">{mem != null ? `${Math.round(mem)}%` : "–"}</span>
                      </div>
                      <div className="fs-node-metric" title={`Disk: ${disk ?? 0}%`}>
                        <span className="fs-metric-tag">DISK</span>
                        <Meter value={disk} thin />
                        <span className="mono fs-metric-num">{disk != null ? `${Math.round(disk)}%` : "–"}</span>
                      </div>
                    </div>

                    <div className={`fs-peak-pill ${isCrit ? "crit" : isWarn ? "warn" : "normal"}`}>
                      {maxStress > 0 ? `${Math.round(maxStress)}% peak` : "–"}
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
