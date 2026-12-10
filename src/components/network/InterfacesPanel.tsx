"use client";

import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import type { InterfaceDto } from "@/lib/api-types";
import { formatBps, utilizationPct } from "@/lib/network-interfaces";
import { DataTable, type Column } from "@/components/DataTable";
import { Meter, Spark } from "@/components/viz";
import { ageFromIso } from "@/lib/ui-format";

const toneOf = (status: number) => (status === 1 ? "var(--good-text)" : status === 2 || status === 7 ? "var(--critical-text)" : "var(--text-faint)");
const seriesValues = (i: InterfaceDto, key: "inBps" | "outBps") => i.series.map((p) => p[key] ?? 0);

const columns: Column<InterfaceDto>[] = [
  { key: "name", header: "Interface", sortValue: (r) => r.name, render: (r) => <span><span className="cell-title">{r.name}</span>{r.alias && <span className="cell-sub">{r.alias}</span>}</span> },
  { key: "status", header: "State", sortValue: (r) => r.operStatus, render: (r) => <span style={{ color: toneOf(r.operStatus), fontWeight: 600 }}>{r.operStatusLabel}</span> },
  { key: "speed", header: "Speed", align: "right", sortValue: (r) => r.speedBps ?? -1, render: (r) => formatBps(r.speedBps) },
  { key: "in", header: "In", align: "right", sortValue: (r) => r.inBps ?? -1, render: (r) => formatBps(r.inBps) },
  { key: "out", header: "Out", align: "right", sortValue: (r) => r.outBps ?? -1, render: (r) => formatBps(r.outBps) },
  { key: "util", header: "Utilisation", width: 130, sortValue: (r) => utilizationPct(r.inBps, r.outBps, r.speedBps) ?? -1, render: (r) => <Meter value={utilizationPct(r.inBps, r.outBps, r.speedBps)} label={`${r.name} utilisation`} thin /> },
  { key: "trend", header: "Traffic", width: 150, render: (r) => (r.series.length > 1 ? <Spark values={seriesValues(r, "inBps").map((v, i) => v + (seriesValues(r, "outBps")[i] ?? 0))} height={28} dot={false} label={`${r.name} traffic`} /> : <span className="muted">–</span>) },
  { key: "seen", header: "Sampled", sortValue: (r) => r.sampledAt, render: (r) => <span title={r.sampledAt}>{ageFromIso(r.sampledAt)}</span> },
];

/** Per-interface state and in/out bits per second for a network device (data from its 'snmp_interfaces' checks). Mount it with the device's server id. */
export function InterfacesPanel({ serverId, hours = 6 }: { serverId: string; hours?: number }) {
  const live = useLiveData(() => api.interfaces(serverId, hours), `interfaces:${serverId}:${hours}`);
  const { data, error } = live;
  const noCheck = data !== null && data.checks.length === 0;
  return (
    <DataTable
      title={`Interface traffic${data ? ` (${data.interfaces.length})` : ""}`} rows={noCheck ? [] : data?.interfaces ?? null} error={error} onRetry={() => void live.reload()}
      rowKey={(r) => `${r.checkId}:${r.ifIndex}`} columns={columns} searchText={(r) => `${r.name} ${r.alias ?? ""}`} searchPlaceholder="Search interfaces…" defaultSort={{ key: "name", dir: "asc" }}
      emptyTitle={noCheck ? "Interface polling is not set up" : "No samples yet"}
      emptyBody={noCheck ? "Add an SNMP interfaces check for this device (SNMP v2c or v3) to see per-port state and traffic." : "The first poll has not completed yet. Rates appear after the second poll."}
      storageKey={`interfaces:${serverId}`}
    />
  );
}
