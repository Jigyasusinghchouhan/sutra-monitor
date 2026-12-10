"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui";

type Loc = { id: string; name: string; region: string | null; assigned: boolean; online: boolean; status: "ok" | "fail" | "unknown" | null; latencyMs: number | null; receivedAt: string | null; error: string | null };
type Data = {
  supported: boolean;
  quorum: number | null;
  locations: Loc[];
  primary: { status: string; latencyMs: number | null; error: string | null; receivedAt: string } | null;
  verdict: { status: string; required?: number; failing?: number; reporting?: number } | null;
};
type Envelope<T> = { data?: T; message?: string | null };

const tone = (s: string | null | undefined) => (s === "ok" ? "good" : s === "fail" ? "critical" : "unknown");

/** Per-location status and latency for one check, with the location assignment and quorum controls. */
export function CheckLocations({ checkId }: { checkId: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [quorum, setQuorum] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const res = await fetch(`/api/checks/${checkId}/locations`, { cache: "no-store" });
    if (!res.ok) { setError("Could not load probe locations."); return; }
    setData(((await res.json()) as Envelope<Data>).data ?? null);
  }, [checkId]);
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 15000); return () => window.clearInterval(t); }, [load]);

  if (!data) return error ? <div role="alert" style={{ color: "var(--critical-text)", fontSize: 12 }}>{error}</div> : null;
  if (!data.supported) return null;
  const assigned = data.locations.filter((l) => l.assigned);
  if (assigned.length === 0 && data.locations.length === 0 && !editing) return null; // no probe locations configured anywhere

  function startEdit() { setSelected(assigned.map((l) => l.id)); setQuorum(data?.quorum ? String(data.quorum) : ""); setError(""); setEditing(true); }
  async function save() {
    setError("");
    const res = await fetch(`/api/checks/${checkId}/locations`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ locationIds: selected, quorum: quorum === "" ? null : Number(quorum) }) });
    if (!res.ok) { setError(((await res.json().catch(() => ({}))) as Envelope<unknown>).message ?? "Could not save."); return; }
    setEditing(false);
    void load();
  }

  const v = data.verdict;
  return (
    <Card style={{ marginBottom: 16 }}>
      <CardHeader>
        <h2>Probe locations</h2>
        {!editing && <Button size="sm" variant="secondary" onClick={startEdit}>Configure</Button>}
      </CardHeader>
      <CardContent>
        {error && <div role="alert" style={{ color: "var(--critical-text)", fontSize: 12, marginBottom: 8 }}>{error}</div>}
        {editing ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, maxWidth: 460 }}>
            <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>The Primary location always runs this check. Add remote locations to require agreement before it counts as DOWN.</div>
            {data.locations.map((l) => (
              <label key={l.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
                <input type="checkbox" checked={selected.includes(l.id)} onChange={() => setSelected((s) => (s.includes(l.id) ? s.filter((x) => x !== l.id) : [...s, l.id]))} />
                {l.name}{l.region ? ` (${l.region})` : ""} {!l.online && <span style={{ color: "var(--text-faint)", fontSize: 11.5 }}>offline</span>}
              </label>
            ))}
            <label style={{ fontSize: 12.5 }}>Locations that must fail for DOWN (blank = majority)
              <Input type="number" min={1} max={20} value={quorum} onChange={(e) => setQuorum(e.target.value)} style={{ maxWidth: 120, marginTop: 4 }} />
            </label>
            <div style={{ display: "flex", gap: 8 }}>
              <Button size="sm" variant="primary" onClick={() => void save()}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </div>
        ) : assigned.length === 0 ? (
          <div style={{ color: "var(--text-faint)", fontSize: 12.5 }}>Runs from the Primary location only.</div>
        ) : (
          <>
            {v && v.required !== undefined && (
              <p style={{ fontSize: 12.5, color: "var(--text-secondary)", margin: "0 0 10px" }}>
                {v.failing} of {v.reporting} reporting locations failing; DOWN needs {v.required}{data.quorum ? "" : " (majority)"}.
              </p>
            )}
            <table style={{ width: "100%", fontSize: 12.5, borderCollapse: "collapse" }}>
              <thead><tr style={{ textAlign: "left", color: "var(--text-faint)" }}><th>Location</th><th>Status</th><th>Latency</th><th>Last result</th><th>Error</th></tr></thead>
              <tbody>
                <tr>
                  <td>Primary</td>
                  <td><StatusBadge status={tone(data.primary?.status)} label={data.primary?.status ?? "no result"} /></td>
                  <td className="mono">{data.primary?.latencyMs != null ? `${data.primary.latencyMs}ms` : "-"}</td>
                  <td className="mono">{data.primary ? new Date(data.primary.receivedAt).toLocaleTimeString() : "-"}</td>
                  <td>{data.primary?.error ?? ""}</td>
                </tr>
                {assigned.map((l) => (
                  <tr key={l.id}>
                    <td>{l.name}{l.region ? <span style={{ color: "var(--text-faint)" }}> ({l.region})</span> : null}{!l.online && <span style={{ color: "var(--warning-text)", marginLeft: 6 }}>offline</span>}</td>
                    <td><StatusBadge status={tone(l.status)} label={l.status ?? "no result"} /></td>
                    <td className="mono">{l.latencyMs != null ? `${l.latencyMs}ms` : "-"}</td>
                    <td className="mono">{l.receivedAt ? new Date(l.receivedAt).toLocaleTimeString() : "-"}</td>
                    <td>{l.error ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </CardContent>
    </Card>
  );
}
