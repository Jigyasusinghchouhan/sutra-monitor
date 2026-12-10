"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LOG_LEVELS, type LogLevel } from "@/lib/logs";
import { Panel, EmptyState, ErrorState } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Entry = { id: string; ts: string; level: LogLevel; service: string; host: string; message: string; tags: Record<string, string> };
type Bucket = { t: string; count: number; errors: number; warnings: number };

const RANGES: Array<{ label: string; ms: number }> = [
  { label: "Last 15 minutes", ms: 15 * 60_000 }, { label: "Last hour", ms: 3600_000 }, { label: "Last 6 hours", ms: 6 * 3600_000 },
  { label: "Last 24 hours", ms: 86400_000 }, { label: "Last 7 days", ms: 7 * 86400_000 },
];
const LEVEL_COLOR: Record<LogLevel, string> = {
  trace: "var(--muted-foreground, #888)", debug: "var(--muted-foreground, #888)", info: "var(--foreground, inherit)",
  warn: "#b7791f", error: "#c53030", fatal: "#c53030",
};

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { cache: "no-store" });
  const body = await response.json().catch(() => ({})) as { error?: string } & T;
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body;
}

export default function LogsPage() {
  const [q, setQ] = useState("");
  const [service, setService] = useState("");
  const [host, setHost] = useState("");
  const [levels, setLevels] = useState<LogLevel[]>([]);
  const [rangeMs, setRangeMs] = useState(3600_000);
  const [live, setLive] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [buckets, setBuckets] = useState<Bucket[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const generation = useRef(0);

  const params = useCallback((extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ from: new Date(Date.now() - rangeMs).toISOString(), to: new Date().toISOString(), ...extra });
    if (q.trim()) p.set("q", q.trim());
    if (service.trim()) p.set("service", service.trim());
    if (host.trim()) p.set("host", host.trim());
    if (levels.length) p.set("level", levels.join(","));
    return p.toString();
  }, [q, service, host, levels, rangeMs]);

  const run = useCallback(async () => {
    const mine = ++generation.current;
    setLoading(true);
    try {
      const [list, histogram] = await Promise.all([
        getJson<{ entries: Entry[]; nextCursor: string | null }>(`/api/logs/search?${params({ limit: "200" })}`),
        getJson<{ buckets: Bucket[] }>(`/api/logs/histogram?${params()}`),
      ]);
      if (mine !== generation.current) return; // a newer search superseded this one
      setEntries(list.entries); setNextCursor(list.nextCursor); setBuckets(histogram.buckets); setError(null); setLoaded(true);
    } catch (e) {
      if (mine === generation.current) setError(e instanceof Error ? e.message : "Search failed.");
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [params]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoading(true);
    try {
      const more = await getJson<{ entries: Entry[]; nextCursor: string | null }>(`/api/logs/search?${params({ limit: "200", cursor: nextCursor })}`);
      setEntries((prev) => [...prev, ...more.entries]); setNextCursor(more.nextCursor); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load more."); } finally { setLoading(false); }
  }

  // Re-run on filter changes (debounced for typing); live tail re-runs every 3 s with a sliding window.
  useEffect(() => {
    const t = setTimeout(() => void run(), 300);
    return () => clearTimeout(t);
  }, [run]);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => void run(), 3000);
    return () => clearInterval(t);
  }, [live, run]);

  const toggleLevel = (l: LogLevel) => setLevels((prev) => (prev.includes(l) ? prev.filter((x) => x !== l) : [...prev, l]));
  const maxCount = Math.max(1, ...buckets.map((b) => b.count));

  return (
    <div className="page">
      <h1>Logs</h1>
      <Panel title="Search" actions={<label className="hint" style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Live tail</label>}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <Input aria-label="Search log text" placeholder='Search text, e.g. timeout "connection refused" -debug' value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: "2 1 280px" }} />
          <Input aria-label="Service" placeholder="Service" value={service} onChange={(e) => setService(e.target.value)} style={{ flex: "1 1 120px" }} />
          <Input aria-label="Host" placeholder="Host" value={host} onChange={(e) => setHost(e.target.value)} style={{ flex: "1 1 120px" }} />
          <select aria-label="Time range" value={rangeMs} onChange={(e) => setRangeMs(Number(e.target.value))} className="input">
            {RANGES.map((r) => <option key={r.ms} value={r.ms}>{r.label}</option>)}
          </select>
        </div>
        <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
          {LOG_LEVELS.map((l) => (
            <Button key={l} type="button" size="sm" variant={levels.includes(l) ? "primary" : "outline"} aria-pressed={levels.includes(l)} onClick={() => toggleLevel(l)}>{l}</Button>
          ))}
          {levels.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={() => setLevels([])}>Clear levels</Button>}
        </div>
      </Panel>

      <Panel title="Volume" sub="Errors in red, warnings in amber">
        {buckets.length === 0 ? <p className="hint">No matching lines in this range.</p> : (
          <div role="img" aria-label="Log volume over time" style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 72 }}>
            {buckets.map((b) => (
              <div key={b.t} title={`${new Date(b.t).toLocaleString()}: ${b.count} lines, ${b.errors} errors, ${b.warnings} warnings`}
                style={{ flex: 1, minWidth: 2, height: `${Math.max(4, (b.count / maxCount) * 100)}%`, background: b.errors > 0 ? "#c53030" : b.warnings > 0 ? "#b7791f" : "var(--primary, #3b82f6)", opacity: 0.85, borderRadius: 1 }} />
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Entries" count={entries.length} flush>
        {error && <ErrorState message={error} onRetry={() => void run()} />}
        {!error && loaded && entries.length === 0 && (
          <EmptyState title="No log lines match" body="Logs arrive from agents that have log shipping enabled (MONITOR_LOG_FILES). Widen the time range or clear filters." />
        )}
        <div style={{ fontFamily: "var(--font-mono, monospace)", fontSize: 12 }}>
          {entries.map((e) => {
            const open = expanded === e.id;
            return (
              <div key={e.id} style={{ borderBottom: "1px solid var(--border, #2224)", padding: "4px 12px" }}>
                <button type="button" onClick={() => setExpanded(open ? null : e.id)} aria-expanded={open}
                  style={{ all: "unset", cursor: "pointer", display: "flex", gap: 10, width: "100%", alignItems: "baseline" }}>
                  <span style={{ opacity: 0.7, whiteSpace: "nowrap" }}>{new Date(e.ts).toLocaleTimeString()}</span>
                  <span style={{ color: LEVEL_COLOR[e.level], width: 44, textTransform: "uppercase", fontWeight: 600 }}>{e.level}</span>
                  <span style={{ opacity: 0.7, whiteSpace: "nowrap" }}>{e.host}{e.service ? ` / ${e.service}` : ""}</span>
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: open ? "pre-wrap" : "nowrap", wordBreak: "break-word" }}>{e.message}</span>
                </button>
                {open && (
                  <div style={{ padding: "6px 0 6px 20px", opacity: 0.85 }}>
                    <div>Time: {e.ts}</div>
                    <div>Host: {e.host || "-"} · Service: {e.service || "-"}</div>
                    {Object.entries(e.tags).length > 0 && <div>Tags: {Object.entries(e.tags).map(([k, v]) => `${k}=${v}`).join(" ")}</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {nextCursor && <div style={{ padding: 12 }}><Button type="button" variant="outline" disabled={loading} onClick={() => void loadMore()}>{loading ? "Loading..." : "Load older"}</Button></div>}
      </Panel>
    </div>
  );
}
