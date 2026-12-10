"use client";

import { useCallback, useEffect, useState } from "react";
import { EmptyState, ErrorState, Panel, Skeleton } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { formatDurationMs, formatSlaPct } from "../../../apps/worker/src/sla-math";
import type { SlaReport } from "../../../apps/worker/src/sla-report";

type Preset = "week" | "month" | "quarter" | "custom";

function query(preset: Preset, from: string, to: string, format?: string) {
  const p = new URLSearchParams({ range: preset });
  if (preset === "custom") { p.set("from", new Date(from).toISOString()); p.set("to", new Date(to).toISOString()); }
  if (format) p.set("format", format);
  return p.toString();
}

const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

export default function SlaReportView() {
  const [preset, setPreset] = useState<Preset>("month");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [report, setReport] = useState<SlaReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [shareMsg, setShareMsg] = useState<string | null>(null);
  const customReady = preset !== "custom" || (from !== "" && to !== "");

  const load = useCallback(async () => {
    if (!customReady) { setLoading(false); return; }
    setLoading(true); setError(null);
    try {
      const response = await fetch(`/api/reports/sla?${query(preset, from, to)}`);
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.success) throw new Error(body?.message ?? `Request failed (${response.status})`);
      setReport(body.data as SlaReport);
    } catch (e) { setReport(null); setError(e instanceof Error ? e.message : "Could not load the report."); }
    finally { setLoading(false); }
  }, [preset, from, to, customReady]);

  useEffect(() => { void load(); }, [load]);

  async function share() {
    setShareMsg(null);
    const response = await fetch("/api/reports/share", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(preset === "custom" ? { range: preset, from: new Date(from).toISOString(), to: new Date(to).toISOString() } : { range: preset }) });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.success) { setShareMsg(body?.message ?? "Could not create the link (admins only)."); return; }
    const url = `${window.location.origin}${body.data.path}`;
    try { await navigator.clipboard.writeText(url); setShareMsg(`Link copied. Expires ${when(body.data.expiresAt)}.`); }
    catch { setShareMsg(`${url} (expires ${when(body.data.expiresAt)})`); }
  }

  const exportQuery = customReady ? query(preset, from, to) : "";
  return (
    <div className="sla-report">
      <Panel title="Report period" actions={customReady && report ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="outline" size="sm" asChild><a href={`/api/reports/sla?${exportQuery}&format=csv`}>Download CSV</a></Button>
          <Button variant="outline" size="sm" asChild><a href={`/api/reports/sla?${exportQuery}&format=html`} target="_blank" rel="noreferrer">Printable report</a></Button>
          <Button variant="outline" size="sm" onClick={() => void share()}>Copy share link</Button>
        </div>) : undefined}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "end" }}>
          <label>Range
            <NativeSelect value={preset} onChange={(e) => setPreset(e.target.value as Preset)} aria-label="Report range">
              <NativeSelectOption value="week">Last 7 days</NativeSelectOption>
              <NativeSelectOption value="month">Previous month</NativeSelectOption>
              <NativeSelectOption value="quarter">Previous quarter</NativeSelectOption>
              <NativeSelectOption value="custom">Custom</NativeSelectOption>
            </NativeSelect>
          </label>
          {preset === "custom" && (<>
            <label>From<Input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>To<Input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </>)}
        </div>
        {shareMsg && <p role="status" className="muted" style={{ marginTop: 8 }}>{shareMsg}</p>}
      </Panel>

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading && !report && <Skeleton height={160} />}
      {!loading && !error && !report && <EmptyState title="Choose a range" body="Pick both dates for a custom range." />}
      {report && (<>
        <Panel title="Summary" sub={`${report.from.slice(0, 10)} to ${report.to.slice(0, 10)} (UTC, end exclusive)`}>
          <dl style={{ display: "flex", gap: 24, flexWrap: "wrap", margin: 0 }}>
            {[
              ["Uptime", `${formatSlaPct(report.overall.uptimePct)} (target ${formatSlaPct(report.slaTargetPct)})`],
              ["Downtime", formatDurationMs(report.overall.downMs)], ["Outages", String(report.overall.outageCount)],
              ["MTTR", formatDurationMs(report.overall.mttrMs)], ["MTBF", formatDurationMs(report.overall.mtbfMs)],
              ["Critical / warning / info", `${report.incidentsBySeverity.critical} / ${report.incidentsBySeverity.warning} / ${report.incidentsBySeverity.info}`],
            ].map(([k, v]) => <div key={k}><dt className="muted">{k}</dt><dd style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>{v}</dd></div>)}
          </dl>
        </Panel>
        <SimpleTable title="Uptime by check" heads={["Check", "Server", "Uptime", "Downtime", "Maint. excluded", "Outages", "MTTR", "MTBF"]} empty="No checks."
          rows={report.checks.map((c) => [c.name, c.serverName ?? "", formatSlaPct(c.uptimePct), formatDurationMs(c.downMs), formatDurationMs(c.excludedMs), String(c.outageCount), formatDurationMs(c.mttrMs), formatDurationMs(c.mtbfMs)])} />
        <SimpleTable title="Uptime by server" heads={["Server", "Checks", "Uptime", "Downtime", "Outages"]} empty="No servers."
          rows={report.servers.map((g) => [g.name, String(g.checks), formatSlaPct(g.uptimePct), formatDurationMs(g.downMs), String(g.outageCount)])} />
        <SimpleTable title="Uptime by tag" heads={["Tag", "Checks", "Uptime", "Downtime", "Outages"]} empty="No servers have tags."
          rows={report.tags.map((g) => [g.name, String(g.checks), formatSlaPct(g.uptimePct), formatDurationMs(g.downMs), String(g.outageCount)])} />
        <SimpleTable title="Availability downtime" heads={["Check", "Server", "Start", "End", "Duration"]} empty="No downtime in this period."
          rows={report.outages.map((o) => [o.checkName, o.serverName ?? "", when(o.start), o.end ? when(o.end) : "ongoing", formatDurationMs(o.durationMs)])} />
        <SimpleTable title="Top 10 noisiest checks" heads={["#", "Check", "Server", "Incidents"]} empty="No incidents in this period."
          rows={report.noisiest.map((n, i) => [String(i + 1), n.name, n.serverName ?? "", String(n.incidents)])} />
        <Panel title="Method"><ul className="muted">{report.notes.map((n) => <li key={n}>{n}</li>)}</ul></Panel>
      </>)}
    </div>
  );
}

function SimpleTable({ title, heads, rows, empty }: { title: string; heads: string[]; rows: string[][]; empty: string }) {
  return (
    <Panel title={title} count={rows.length} flush>
      {rows.length === 0 ? <p className="muted" style={{ padding: 12 }}>{empty}</p> : (
        <div style={{ overflowX: "auto" }}>
          <table className="data-table" style={{ width: "100%" }}>
            <thead><tr>{heads.map((h) => <th key={h} style={{ textAlign: "left" }}>{h}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
          </table>
        </div>)}
    </Panel>
  );
}
