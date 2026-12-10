"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui";

type Location = { id: string; name: string; region: string | null; probeVersion: string | null; lastSeenAt: string | null; online: boolean; enrolled: boolean; checkCount: number };
type Envelope<T> = { data?: T; message?: string | null };

/** Management of remote probe locations (apps/probe). The central worker is the built-in "Primary" location. */
export function ProbeLocationsSection() {
  const [locations, setLocations] = useState<Location[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [region, setRegion] = useState("");
  const [token, setToken] = useState<{ name: string; value: string } | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const res = await fetch("/api/probe-locations", { cache: "no-store" });
    if (!res.ok) { setLocations([]); setError("Could not load probe locations."); return; }
    setLocations(((await res.json()) as Envelope<{ locations: Location[] }>).data?.locations ?? []);
  }, []);
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 30000); return () => window.clearInterval(t); }, [load]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const res = await fetch("/api/probe-locations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, region }) });
    const body = (await res.json().catch(() => ({}))) as Envelope<{ enrollmentToken: string }>;
    if (!res.ok || !body.data) { setError(body.message ?? "Could not create the location."); return; }
    setToken({ name, value: body.data.enrollmentToken });
    setAdding(false); setName(""); setRegion("");
    void load();
  }
  async function reissue(l: Location) {
    setError("");
    const res = await fetch(`/api/probe-locations/${l.id}/token`, { method: "POST" });
    const body = (await res.json().catch(() => ({}))) as Envelope<{ enrollmentToken: string }>;
    if (!res.ok || !body.data) { setError(body.message ?? "Could not issue a token."); return; }
    setToken({ name: l.name, value: body.data.enrollmentToken });
  }
  async function remove(l: Location) {
    if (!window.confirm(`Remove probe location "${l.name}"? Its probe stops working and it is unassigned from ${l.checkCount} check(s).`)) return;
    const res = await fetch(`/api/probe-locations/${l.id}`, { method: "DELETE" });
    if (!res.ok) setError("Could not remove the location."); else void load();
  }

  return (
    <Card style={{ marginTop: 16 }}>
      <CardHeader>
        <h2>Probe locations</h2>
        {!adding && <Button variant="primary" size="sm" onClick={() => { setError(""); setAdding(true); }}>Add location</Button>}
      </CardHeader>
      <CardContent>
        <p style={{ color: "var(--text-secondary)", fontSize: 12.5, margin: "0 0 12px" }}>
          Run website, SSL, DNS and TCP checks from several places. The central worker is the built-in <strong>Primary</strong> location; each remote
          location runs the lightweight probe in <span className="mono">apps/probe</span>. Assign locations on a check&apos;s page: it is DOWN only when a quorum
          (default: majority) of locations fail, which filters out one-region network blips.
        </p>
        {error && <div role="alert" style={{ color: "var(--critical-text)", fontSize: 12, marginBottom: 8 }}>{error}</div>}
        {token && (
          <div className="banner banner-info" style={{ marginBottom: 12, fontSize: 12.5 }}>
            <div>Enrollment token for <strong>{token.name}</strong> (single-use, valid 15 minutes, shown once):</div>
            <div className="mono" style={{ wordBreak: "break-all", margin: "6px 0" }}>{token.value}</div>
            <div className="mono" style={{ wordBreak: "break-all" }}>MONITOR_URL={typeof window !== "undefined" ? window.location.origin : ""} MONITOR_PROBE_TOKEN={token.value} docker compose -f apps/probe/docker-compose.yml up -d</div>
            <Button size="sm" variant="ghost" onClick={() => setToken(null)} style={{ marginTop: 6 }}>Dismiss</Button>
          </div>
        )}
        {adding && (
          <form onSubmit={create} style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 420, marginBottom: 16 }}>
            <div className="field"><Label>Name</Label><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Frankfurt" maxLength={80} required /></div>
            <div className="field"><Label>Region (optional)</Label><Input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="e.g. eu-central" maxLength={80} /></div>
            <div style={{ display: "flex", gap: 8 }}>
              <Button type="submit" variant="primary" size="sm">Create and get token</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(false)}>Cancel</Button>
            </div>
          </form>
        )}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", padding: "10px 0", borderTop: "1px solid var(--border)" }}>
          <div style={{ flex: "1 1 220px" }}><div className="cell-title">Primary</div><span style={{ color: "var(--text-faint)", fontSize: 11.5 }}>Built in: the central worker</span></div>
          <StatusBadge status="good" label="Built in" />
        </div>
        {locations === null && <div style={{ color: "var(--text-faint)", fontSize: 12.5 }}>Loading…</div>}
        {(locations ?? []).map((l) => (
          <div key={l.id} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", padding: "10px 0", borderTop: "1px solid var(--border)" }}>
            <div style={{ flex: "1 1 220px" }}>
              <div className="cell-title">{l.name}{l.region ? <span style={{ color: "var(--text-faint)", fontWeight: 400 }}> ({l.region})</span> : null}</div>
              <span style={{ color: "var(--text-faint)", fontSize: 11.5 }}>
                {l.checkCount} check(s){l.probeVersion ? ` · v${l.probeVersion}` : ""}{l.lastSeenAt ? ` · seen ${new Date(l.lastSeenAt).toLocaleString()}` : ""}
              </span>
            </div>
            <StatusBadge status={l.online ? "good" : l.enrolled ? "warning" : "unknown"} label={l.online ? "Online" : l.enrolled ? "Offline" : "Awaiting enrollment"} />
            <Button size="sm" variant="secondary" onClick={() => void reissue(l)}>New token</Button>
            <Button size="sm" variant="danger" onClick={() => void remove(l)}>Remove</Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
