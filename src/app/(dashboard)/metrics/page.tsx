"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Panel, EmptyState, ErrorState } from "@/components/ui";
import { RangeToggle } from "@/components/Chart";
import { TrendChart } from "@/components/viz";
import { Button } from "@/components/ui/button";
import { useIsAdmin } from "@/components/features/f13-states";
import { AGGREGATIONS, type Aggregation } from "@/lib/custom-metrics";

type Series = { id: number; name: string; tags: Record<string, string>; source: string; lastValue: number | null; lastAt: string | null };
type QueryData = { points: Array<{ t: string; value: number }>; stepSec: number };
type TokenRow = { id: string; label: string; scope: "ingest" | "scrape"; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

const RANGES = ["15m", "1h", "6h", "24h", "7d"] as const;

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init });
  const body = await res.json().catch(() => null) as { success?: boolean; data?: T; message?: string } | null;
  if (!res.ok || !body?.success) throw new Error(body?.message ?? `Request failed (${res.status})`);
  return body.data as T;
}

const fmt = (v: number) => (Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 0 }) : Number(v.toPrecision(4)).toString());

export default function MetricsPage() {
  const isAdmin = useIsAdmin();
  const [series, setSeries] = useState<Series[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState<string>("");
  const [tagFilter, setTagFilter] = useState("");
  const [range, setRange] = useState<string>("1h");
  const [agg, setAgg] = useState<Aggregation>("avg");
  const [data, setData] = useState<QueryData | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);

  useEffect(() => {
    call<{ series: Series[] }>("/api/metrics/series").then((d) => { setSeries(d.series); setName((cur) => cur || d.series[0]?.name || ""); }).catch((e: Error) => setError(e.message));
  }, []);

  const names = useMemo(() => [...new Set((series ?? []).map((s) => s.name))], [series]);
  const selected = useMemo(() => (series ?? []).filter((s) => s.name === name), [series, name]);

  const runQuery = useCallback(async () => {
    if (!name) return;
    setQueryError(null);
    try {
      const q = new URLSearchParams({ name, range, agg });
      if (tagFilter.trim()) q.set("tags", tagFilter.trim());
      setData(await call<QueryData>(`/api/metrics/query?${q}`));
    } catch (e) { setData(null); setQueryError((e as Error).message); }
  }, [name, range, agg, tagFilter]);
  useEffect(() => { void runQuery(); }, [runQuery]);

  const values = data?.points.map((p) => p.value) ?? [];
  const stats = values.length ? { min: Math.min(...values), max: Math.max(...values), last: values[values.length - 1] } : null;

  return (
    <div className="page">
      <header className="page-head"><h1>Metrics</h1><p className="page-sub">Custom metrics pushed to the ingest API or sent by an agent&apos;s StatsD listener.</p></header>
      {error ? <ErrorState message={error} /> : series === null ? <p>Loading...</p> : names.length === 0 ? (
        <EmptyState title="No custom metrics yet" description="Create an ingest token below and POST JSON points to /api/metrics/ingest, or enable the StatsD listener on an agent (MONITOR_STATSD_ENABLED=true)." />
      ) : (
        <Panel title="Explorer" actions={<RangeToggle value={range} onChange={setRange} options={RANGES} />}>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
            <label>Metric <select value={name} onChange={(e) => setName(e.target.value)}>{names.map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
            <label>Aggregation <select value={agg} onChange={(e) => setAgg(e.target.value as Aggregation)}>{AGGREGATIONS.map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
            <label>Tags <input value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} placeholder="host:web1,env:prod" aria-label="Tag filter" /></label>
          </div>
          {queryError ? <ErrorState message={queryError} onRetry={() => void runQuery()} /> : data && values.length > 1 ? (
            <>
              <TrendChart values={values} min={Math.min(...values)} max={Math.max(...values) === Math.min(...values) ? Math.max(...values) + 1 : Math.max(...values)} unit="" height={160} />
              <p className="mono" style={{ marginTop: 8 }}>latest {fmt(stats!.last)} - min {fmt(stats!.min)} - max {fmt(stats!.max)} - step {data.stepSec}s ({agg})</p>
            </>
          ) : <EmptyState compact title="No points in this range" description="Try a longer range or remove the tag filter." />}
          <table className="data-table" style={{ marginTop: 12, width: "100%" }}>
            <thead><tr><th>Series tags</th><th>Source</th><th>Latest</th><th>Seen</th></tr></thead>
            <tbody>{selected.map((s) => (
              <tr key={s.id}><td className="mono">{Object.entries(s.tags).map(([k, v]) => `${k}:${v}`).join(", ") || "(none)"}</td><td>{s.source === "ingest" ? "API" : "Agent"}</td><td className="mono">{s.lastValue === null ? "-" : fmt(s.lastValue)}</td><td>{s.lastAt ? new Date(s.lastAt).toLocaleString() : "-"}</td></tr>
            ))}</tbody>
          </table>
        </Panel>
      )}
      {isAdmin && <TokenPanel />}
    </div>
  );
}

function TokenPanel() {
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [label, setLabel] = useState("");
  const [scope, setScope] = useState<"ingest" | "scrape">("ingest");
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => call<{ tokens: TokenRow[] }>("/api/metrics/tokens").then((d) => setTokens(d.tokens)).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);

  async function create() {
    setError(null);
    try {
      const r = await call<{ token: string }>("/api/metrics/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label, scope }) });
      setCreated(r.token); setLabel(""); await load();
    } catch (e) { setError((e as Error).message); }
  }
  async function revoke(id: string) {
    setError(null);
    try { await call(`/api/metrics/tokens/${id}`, { method: "DELETE" }); await load(); } catch (e) { setError((e as Error).message); }
  }

  return (
    <Panel title="Access tokens" sub="Ingest tokens push metrics; scrape tokens read /api/metrics/prometheus.">
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label, e.g. billing-service" maxLength={80} aria-label="Token label" />
        <select value={scope} onChange={(e) => setScope(e.target.value as "ingest" | "scrape")} aria-label="Token scope"><option value="ingest">ingest</option><option value="scrape">scrape</option></select>
        <Button type="button" onClick={() => void create()} disabled={!label.trim()}>Create token</Button>
      </div>
      {created && <p className="mono" role="status">Copy now, it is shown once: {created}</p>}
      {error && <ErrorState message={error} />}
      <table className="data-table" style={{ width: "100%" }}>
        <thead><tr><th>Label</th><th>Scope</th><th>Last used</th><th /></tr></thead>
        <tbody>{tokens.map((t) => (
          <tr key={t.id}><td>{t.label}</td><td>{t.scope}</td><td>{t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : "never"}</td>
            <td>{t.revokedAt ? "revoked" : <Button type="button" variant="outline" onClick={() => void revoke(t.id)}>Revoke</Button>}</td></tr>
        ))}</tbody>
      </table>
    </Panel>
  );
}
