"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { ServerDto } from "@/lib/api-types";
import { AGENT_STATUS, HEALTH_STATUS, heartbeatAgeLabel } from "@/lib/status";
import { isOsFamily, OS_FAMILY_EMOJI, OS_FAMILY_SHORT } from "@/lib/os-family";
import { Meter } from "@/components/viz";
import { EmptyState, Panel } from "@/components/ui";
import { IconInbox } from "@/components/icons";
import { Skeleton } from "@/components/ui/skeleton";

type SortKey = "status" | "name" | "cpu" | "mem" | "disk" | "seen";

const HEALTH_RANK = { unhealthy: 0, unknown: 1, healthy: 2 } as const;
const AGENT_RANK = { offline: 0, stale: 1, pending: 2, connected: 3 } as const;
const STATUS_ICON = { unhealthy: "✕", unknown: "?", healthy: "✓" } as const;

function compare(a: ServerDto, b: ServerDto, key: SortKey): number {
  switch (key) {
    case "status": return HEALTH_RANK[a.healthStatus] - HEALTH_RANK[b.healthStatus] || AGENT_RANK[a.agentStatus] - AGENT_RANK[b.agentStatus] || a.name.localeCompare(b.name);
    case "name": return a.name.localeCompare(b.name);
    case "cpu": return (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1);
    case "mem": return (b.memPercent ?? -1) - (a.memPercent ?? -1);
    case "disk": return (b.diskPercent ?? -1) - (a.diskPercent ?? -1);
    case "seen": return (b.heartbeatAgeSec ?? -1) - (a.heartbeatAgeSec ?? -1);
  }
}

function MiniMeter({ label, value }: { label: string; value: number | null }) {
  return (
    <span className="inline-flex items-center gap-1.5" style={{ minWidth: 82 }}>
      <span style={{ width: 44, flexShrink: 0 }}><Meter value={value} label={label} thin /></span>
      <span className="mono tabular" style={{ fontSize: 11, color: value == null ? "var(--text-faint)" : "var(--text-secondary)", width: 28, textAlign: "right" }}>{value == null ? "–" : `${Math.round(value)}%`}</span>
    </span>
  );
}

export function FleetTable({ servers, error, onRetry }: { servers: ServerDto[] | null; error: string | null; onRetry: () => void }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("status");
  const [showAll, setShowAll] = useState(false);

  const rows = useMemo(() => {
    if (!servers) return null;
    const q = query.trim().toLowerCase();
    const filtered = q ? servers.filter((s) => [s.name, s.hostLabel, s.environment, s.osFamily ?? "", ...s.tags].some((v) => v.toLowerCase().includes(q))) : servers;
    return [...filtered].sort((a, b) => compare(a, b, sort));
  }, [servers, query, sort]);

  const LIMIT = 25;
  const visible = rows && !showAll && !query ? rows.slice(0, LIMIT) : rows;

  const actions = (
    <span className="inline-flex items-center gap-2 flex-wrap">
      <input
        type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search servers…" aria-label="Search servers"
        style={{ background: "var(--surface)", border: "1px solid var(--border-strong)", borderRadius: 6, color: "var(--text-primary)", fontSize: 12.5, height: 28, padding: "0 8px", width: 170 }}
      />
      <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort servers"
        style={{ background: "var(--surface)", border: "1px solid var(--border-strong)", borderRadius: 6, color: "var(--text-primary)", fontSize: 12.5, height: 28, padding: "0 6px" }}>
        <option value="status">Worst first</option>
        <option value="name">Name</option>
        <option value="cpu">CPU high</option>
        <option value="mem">Memory high</option>
        <option value="disk">Disk high</option>
        <option value="seen">Longest silent</option>
      </select>
      <Link href="/servers" className="link-quiet">All servers &rarr;</Link>
    </span>
  );

  return (
    <Panel title="Fleet" count={servers ? servers.length : undefined} flush actions={actions}>
      {error && !servers ? (
        <div className="panel-pad" role="alert">{error} <button type="button" className="link-quiet" onClick={onRetry}>Retry</button></div>
      ) : !visible ? (
        <div className="panel-pad" aria-busy="true" aria-label="Loading fleet">
          {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} style={{ height: 30, marginBottom: 6 }} />)}
        </div>
      ) : servers && servers.length === 0 ? (
        <EmptyState icon={<IconInbox className="icon-svg" />} title="No servers yet" body="Add a server under Servers, then install the agent to see its health here." />
      ) : visible.length === 0 ? (
        <EmptyState icon={<IconInbox className="icon-svg" />} title="No matches" body={`No server matches "${query}".`} />
      ) : (
        <>
          <div style={{ overflowX: "auto" }}>
            <table style={{ borderCollapse: "collapse", fontSize: 12.5, width: "100%" }}>
              <thead>
                <tr style={{ color: "var(--text-faint)", fontSize: 11, textAlign: "left", textTransform: "uppercase" }}>
                  <th scope="col" style={{ padding: "6px 12px" }}>Status</th>
                  <th scope="col" style={{ padding: "6px 8px" }}>Server</th>
                  <th scope="col" style={{ padding: "6px 8px" }}>CPU</th>
                  <th scope="col" style={{ padding: "6px 8px" }}>Memory</th>
                  <th scope="col" style={{ padding: "6px 8px" }}>Disk</th>
                  <th scope="col" style={{ padding: "6px 12px", textAlign: "right" }}>Last seen</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const h = HEALTH_STATUS[r.healthStatus];
                  const agent = AGENT_STATUS[r.agentStatus];
                  const reason = r.healthStatus === "unhealthy" ? (r.healthReasons[0] ?? "Unhealthy") : r.healthStatus === "unknown" ? agent.label : null;
                  return (
                    <tr key={r.id} className="fleet-row" style={{ borderTop: "1px solid var(--border)" }}>
                      <td style={{ padding: "6px 12px", whiteSpace: "nowrap" }}>
                        <span className="inline-flex items-center gap-1.5">
                          <span className={`health-dot ${r.healthStatus}`} aria-hidden="true" />
                          <span aria-hidden="true" style={{ fontSize: 11 }}>{STATUS_ICON[r.healthStatus]}</span>
                          <span style={{ fontWeight: 600 }}>{h.label}</span>
                        </span>
                      </td>
                      <td style={{ padding: "6px 8px", maxWidth: 320 }}>
                        <Link href={`/servers/${r.id}`} className="inline-flex items-center gap-1.5" style={{ color: "var(--text-primary)", fontWeight: 600, maxWidth: "100%" }}>
                          {isOsFamily(r.osFamily) && <span aria-hidden="true" title={OS_FAMILY_SHORT[r.osFamily]}>{OS_FAMILY_EMOJI[r.osFamily]}</span>}
                          {isOsFamily(r.osFamily) && <span className="sr-only">{OS_FAMILY_SHORT[r.osFamily]}</span>}
                          <span className="truncate">{r.name}</span>
                        </Link>
                        {reason && <div className="truncate" style={{ color: "var(--text-faint)", fontSize: 11.5 }}>{reason}</div>}
                      </td>
                      <td style={{ padding: "6px 8px" }}><MiniMeter label="CPU" value={r.cpuPercent} /></td>
                      <td style={{ padding: "6px 8px" }}><MiniMeter label="Memory" value={r.memPercent} /></td>
                      <td style={{ padding: "6px 8px" }}><MiniMeter label="Disk" value={r.diskPercent} /></td>
                      <td className="mono" style={{ padding: "6px 12px", textAlign: "right", whiteSpace: "nowrap", color: "var(--text-secondary)" }}>{heartbeatAgeLabel(r.heartbeatAgeSec)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows && !query && !showAll && rows.length > LIMIT && (
            <div className="panel-pad" style={{ textAlign: "center" }}>
              <button type="button" className="link-quiet" onClick={() => setShowAll(true)}>Show all {rows.length} servers</button>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
