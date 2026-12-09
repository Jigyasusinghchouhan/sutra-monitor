"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { legacyGet, type UptimeOverview } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { checkTypeLabel } from "@/lib/ui-format";
import { DataTable, type Column } from "@/components/DataTable";
import { Sparkline } from "@/components/StatCard";
import { StatCard } from "@/components/StatCard";
import { IconClock } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Row = UptimeOverview["checks"][number];

/** SLA target + real 30-day uptime per check (the old Uptime page, now part of Configuration → Monitoring). */
export default function UptimeSection() {
  const { data, error, reload } = useLiveData(() => legacyGet<UptimeOverview>("/uptime"), "uptime-config");
  const [target, setTarget] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => { if (data && target === "") setTarget(data.targetPct.toFixed(2)); }, [data, target]);

  async function save() {
    const value = Number(target);
    if (!Number.isFinite(value) || value <= 0 || value > 100) { setMessage("Enter a percentage between 0 and 100."); return; }
    setSaving(true); setMessage("");
    try {
      const r = await fetch("/api/uptime", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetPct: value }) });
      setMessage(r.ok ? "Target saved." : "Could not save the target."); if (r.ok) void reload();
    } finally { setSaving(false); }
  }

  const fleet = data?.fleetUptimePct;
  const columns: Column<Row>[] = [
    { key: "name", header: "Check", sortValue: (r) => r.name, render: (r) => <><Link href={`/checks/${r.id}`} className="link-accent cell-title">{r.name}</Link><span className="cell-sub">{r.serverName ?? checkTypeLabel(r.checkType)}</span></> },
    { key: "trend", header: "30-day history", render: (r) => <Sparkline values={r.history.map((v) => v ?? 0)} tone="good" width={140} height={26} label={`${r.name} uptime history`} /> },
    { key: "pct", header: "Uptime", align: "right", sortValue: (r) => r.uptimePct, render: (r) => <span className="mono">{r.uptimePct != null ? `${r.uptimePct.toFixed(2)}%` : "–"}</span> },
  ];

  return (
    <div className="stack">
      <div className="page-head" style={{ marginBottom: 0 }}><div><h2 style={{ fontSize: 15, margin: 0 }}>Uptime &amp; SLA</h2><p>Real 30-day uptime computed from check history.</p></div></div>
      <div className="stat-grid dense" style={{ marginBottom: 0 }}>
        <StatCard label="Fleet uptime (30d)" value={fleet != null ? `${fleet.toFixed(3)}%` : "–"} tone={fleet == null ? "unknown" : data && fleet >= data.targetPct ? "good" : "critical"} />
        <StatCard label="Incidents this month" value={data?.incidentsThisMonth ?? "–"} tone="info" />
        <div className="stat-card tone-info">
          <Label className="stat-card-label" htmlFor="sla-target">SLA target</Label>
          <div className="row-wrap" style={{ flexWrap: "nowrap" }}>
            <Input id="sla-target" className="mono" style={{ width: 90, padding: "4px 8px", fontSize: 15, fontWeight: 700 }} inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} />
            <span>%</span>
            <Button variant="secondary" size="sm" disabled={saving} onClick={() => void save()}>Save</Button>
          </div>
          {message && <span className="stat-card-sub" role="status">{message}</span>}
        </div>
      </div>
      <DataTable title="Uptime per check" rows={data?.checks ?? null} error={error} onRetry={() => void reload()} rowKey={(r) => r.id} columns={columns}
        searchText={(r) => `${r.name} ${r.serverName ?? ""}`} searchPlaceholder="Search checks…" defaultSort={{ key: "pct", dir: "asc" }} emptyIcon={<IconClock className="icon-svg" />} emptyTitle="No checks yet" emptyBody="Uptime appears once checks have history." storageKey="cfg-uptime" defaultCollapsed initialPageSize={10} />
    </div>
  );
}
