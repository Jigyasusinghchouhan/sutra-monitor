"use client";

import Link from "next/link";
import { useMemo } from "react";
import type { CheckDto } from "@/lib/api-types";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { CHECK_STATUS, frequencyLabel, FREQUENCIES } from "@/lib/status";
import { RANK, ageFromIso, checkTypeLabel, CATEGORY_OPTIONS, fmtDateTime, dash } from "@/lib/ui-format";
import { DataTable, type Column, type FilterDef } from "@/components/DataTable";
import { CategoryTag, StatusTag, statusOptions } from "@/components/Badges";
import { StatCard } from "@/components/StatCard";
import { IconActivity } from "@/components/icons";
import { CheckDownFor } from "@/components/features/f03-downfor";
import { SnoozeRowAction } from "@/components/features/f04-snooze";

export function ChecksTab({ serverId }: { serverId: string }) {
  const { data, error, reload, loading } = useLiveData(() => api.checks(serverId), `checks:${serverId}`);
  const sum = data?.summary;

  const types = useMemo(() => Array.from(new Set((data?.checks ?? []).map((c) => c.checkType))).sort().map((t) => ({ value: t, label: checkTypeLabel(t) })), [data]);
  const freqs = useMemo(() => Array.from(new Set((data?.checks ?? []).map((c) => c.frequencySec))).sort((a, b) => a - b).map((s) => ({ value: String(s), label: frequencyLabel(s) })), [data]);

  const columns: Column<CheckDto>[] = [
    { key: "name", header: "Check", sortValue: (r) => r.name, render: (r) => <><Link href={`/checks/${r.id}`} className="link-accent cell-title">{r.name}</Link><span className="cell-sub mono">{r.target}</span></> },
    { key: "type", header: "Type", sortValue: (r) => r.checkType, render: (r) => <span style={{ textTransform: "capitalize" }}>{checkTypeLabel(r.checkType)}</span> },
    { key: "cat", header: "Category", sortValue: (r) => r.category, render: (r) => <CategoryTag category={r.category} /> },
    { key: "status", header: "Status", sortValue: (r) => RANK.check[r.status], render: (r) => <><StatusTag kind="check" value={r.status} />{r.status === "failing" && r.failureReason && <span className="cell-sub" style={{ color: "var(--critical-text)" }}>{r.failureReason}</span>}<CheckDownFor serverId={serverId} checkId={r.status === "failing" ? r.id : null} className="f03-downfor--block" /></> },
    { key: "active", header: "Active", sortValue: (r) => (r.enabled ? 1 : 0), render: (r) => <StatusTag kind="active" value={r.enabled ? "active" : "disabled"} /> },
    { key: "freq", header: "Frequency", sortValue: (r) => r.frequencySec, render: (r) => <span className="mono">{frequencyLabel(r.frequencySec)}</span> },
    { key: "last", header: "Last checked", sortValue: (r) => r.lastChecked, render: (r) => <span className="mono" title={fmtDateTime(r.lastChecked)}>{r.lastChecked ? ageFromIso(r.lastChecked) : "never"}</span> },
    { key: "fail", header: "Last failure", sortValue: (r) => r.lastFailure, render: (r) => <span className="mono">{r.lastFailure ? ageFromIso(r.lastFailure) : "–"}</span> },
    { key: "sev", header: "Severity", sortValue: (r) => r.severity, render: (r) => <StatusTag kind="severity" value={r.severity} /> },
    { key: "inc", header: "Incident", render: (r) => (r.hasOpenIncident ? <Link href="/incidents" className="link-accent">Open</Link> : <span className="muted">{dash(null)}</span>) },
    { key: "snooze", header: "Snooze", align: "right", render: (r) => <SnoozeRowAction checkId={r.id} failing={r.status === "failing"} row={r} onChanged={() => void reload()} /> },
  ];
  const filters: FilterDef<CheckDto>[] = [
    { type: "select", key: "status", label: "Status", options: statusOptions("check"), match: (r, v) => r.status === v },
    { type: "select", key: "active", label: "State", options: statusOptions("active"), match: (r, v) => (v === "active") === r.enabled },
    { type: "select", key: "type", label: "Type", options: types, match: (r, v) => r.checkType === v },
    { type: "select", key: "category", label: "Category", options: CATEGORY_OPTIONS, match: (r, v) => r.category === v },
    { type: "select", key: "freq", label: "Frequency", options: freqs.length ? freqs : FREQUENCIES.map((f) => ({ value: String(f.seconds), label: f.label })), match: (r, v) => String(r.frequencySec) === v },
  ];

  return (
    <div className="stack">
      <div className="stat-grid dense" style={{ marginBottom: 0 }} aria-busy={loading}>
        <StatCard label="Total checks" value={sum?.total ?? "–"} tone="info" />
        <StatCard label={CHECK_STATUS.passing.label} value={sum?.passing ?? "–"} tone="good" />
        <StatCard label={CHECK_STATUS.failing.label} value={sum?.failing ?? "–"} tone={sum && sum.failing > 0 ? "critical" : "good"} />
        <StatCard label="Active" value={sum?.active ?? "–"} tone="info" />
        <StatCard label={CHECK_STATUS.disabled.label} value={sum?.disabled ?? "–"} tone="unknown" />
      </div>
      <DataTable title="Checks" rows={data?.checks ?? null} error={error} onRetry={() => void reload()} rowKey={(r) => r.id} columns={columns} filters={filters}
        searchText={(r) => `${r.name} ${r.target} ${r.checkType}`} searchPlaceholder="Search checks…" defaultSort={{ key: "status", dir: "asc" }}
        rowClassName={(r) => (r.status === "failing" ? "dt-row-bad" : undefined)} emptyIcon={<IconActivity className="icon-svg" />} emptyTitle="No checks" emptyBody="Checks appear once the agent discovers services and containers on this server." storageKey="srv-checks" viewsKey="server-checks" />
    </div>
  );
}
