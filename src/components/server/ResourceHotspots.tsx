"use client";

import Link from "next/link";
import type { ServerDto } from "@/lib/api-types";
import type { Tone } from "@/lib/status";
import { Panel } from "@/components/ui";
import { Dot, Meter } from "@/components/viz";
import { IconCpu, IconDatabase, IconHardDrive } from "@/components/icons";

type Key = "cpuPercent" | "memPercent" | "diskPercent";
const COLS: Array<{ key: Key; label: string; icon: typeof IconCpu }> = [
  { key: "cpuPercent", label: "CPU", icon: IconCpu },
  { key: "memPercent", label: "Memory", icon: IconDatabase },
  { key: "diskPercent", label: "Disk", icon: IconHardDrive },
];

const top = (rows: ServerDto[], key: Key) =>
  rows.filter((r) => r[key] !== null && r[key] !== undefined).sort((a, b) => (b[key] as number) - (a[key] as number)).slice(0, 5);

/** The five busiest servers per resource, each linking to the server — so a page can start at the worst one. */
export function ResourceHotspots({ rows }: { rows: ServerDto[] | null | undefined }) {
  if (!rows || rows.every((r) => COLS.every((c) => r[c.key] == null))) return null;
  return (
    <div style={{ marginBottom: 16 }}>
      <Panel title="Resource hot spots" sub="top 5 per resource">
        <div style={{ display: "grid", gap: 20, gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" }}>
          {COLS.map((c) => {
            const Icon = c.icon;
            return (
              <div key={c.key} className="hotspot-column">
                <div className="hotspot-col-head">
                  <Icon className="icon-svg hotspot-icon" />
                  <span className="mcard-label">{c.label}</span>
                </div>
                <ul className="hotspot-list">
                  {top(rows, c.key).map((r) => {
                    const v = r[c.key] as number;
                    const tone: Tone = v >= 90 ? "critical" : v >= 80 ? "warning" : "good";
                    return (
                      <li key={r.id} className={`hotspot-item ${v >= 90 ? "is-crit" : v >= 80 ? "is-warn" : ""}`}>
                        <Link href={`/servers/${r.id}`} className="hotspot-link">
                          <span className="hotspot-row">
                            <span className="hotspot-server-name">
                              <Dot tone={r.healthStatus === "unhealthy" ? "critical" : r.healthStatus === "healthy" ? "good" : "unknown"} />
                              <span className="truncate">{r.name}</span>
                            </span>
                            <span className="hotspot-vals">
                              {v >= 90 && <span className="hotspot-tag crit">CRIT</span>}
                              {v >= 80 && v < 90 && <span className="hotspot-tag warn">WARN</span>}
                              <span className={`tabular mono tone-${tone} hotspot-pct`}>{Math.round(v)}%</span>
                            </span>
                          </span>
                          <Meter value={v} thin label={`${r.name} ${c.label}`} />
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      </Panel>
    </div>
  );
}

