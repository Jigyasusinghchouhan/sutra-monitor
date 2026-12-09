"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

type Posture = {
  production: boolean;
  deadman: { configured: boolean; required: boolean };
  keyEscrow: { acknowledged: boolean; acknowledgedAt: string | null; acknowledgedBy: string | null; note: string };
  mfa: { enforceAdmins: boolean };
};
type RetentionView = {
  defaults: Record<string, number>; overrides: Record<string, number>; effective: Record<string, number>;
  meta: Record<string, { label: string; min: number; max: number; help: string }>; updatedAt: string | null; updatedBy: string | null;
};
type Storage = {
  databaseBytes: number;
  tables: Array<{ name: string; bytes: number; estRows: number }>;
  checkResults: { partitions: Array<{ name: string; day: string | null; bytes: number; estRows: number }>; ingestedLastHour: number; ingestedLast24h: number };
  generatedAt: string;
};

const fmtBytes = (n: number) => n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(2)} GB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const json = await r.json().catch(() => ({})) as T & { error?: string };
  if (!r.ok) throw new Error(json.error ?? `Request failed (${r.status})`);
  return json;
}

export function SystemSection() {
  const [posture, setPosture] = useState<Posture | null>(null);
  const [retention, setRetention] = useState<RetentionView | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [storage, setStorage] = useState<Storage | null>(null);
  const [note, setNote] = useState("");
  const [confirmEscrow, setConfirmEscrow] = useState(false);
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(today());
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [message, setMessage] = useState<{ tone: "good" | "critical"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, r, s] = await Promise.all([api<Posture>("/api/system/posture"), api<RetentionView>("/api/system/retention"), api<Storage>("/api/system/storage")]);
      setPosture(p); setRetention(r); setStorage(s);
      setDraft(Object.fromEntries(Object.entries(r.effective).map(([k, v]) => [k, String(v)])));
    } catch (e) { setMessage({ tone: "critical", text: e instanceof Error ? e.message : "Could not load system settings." }); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setMessage(null);
    try { await fn(); setMessage({ tone: "good", text: ok }); await load(); }
    catch (e) { setMessage({ tone: "critical", text: e instanceof Error ? e.message : "Failed." }); }
  }

  function saveRetention(e: FormEvent) {
    e.preventDefault();
    if (!retention) return;
    // Only values that differ from the built-in default are stored as overrides.
    const overrides: Record<string, number> = {};
    for (const [k, v] of Object.entries(draft)) if (Number(v) !== retention.defaults[k]) overrides[k] = Number(v);
    void run(() => api("/api/system/retention", "PUT", { overrides }), "Retention saved. It applies at the worker's next retention run (every 6 hours).");
  }

  const exportHref = `/api/audit-log/export?format=${format}&from=${from}&to=${new Date(new Date(to).getTime() + 86400_000).toISOString().slice(0, 10)}`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {message && <p role="status" style={{ margin: 0, fontSize: 13, color: message.tone === "good" ? "var(--good-text)" : "var(--critical-text)" }}>{message.text}</p>}

      <Card>
        <CardHeader><h2>Monitoring-the-monitor safeguards</h2></CardHeader>
        <CardContent style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {posture && (
            <>
              <div>
                <strong>Dead-man&apos;s switch</strong>{" "}
                {posture.deadman.configured ? <span>configured.</span>
                  : posture.deadman.required ? <span className="banner banner-critical" role="alert">Not configured. Set MONITOR_DEADMAN_URL: without it nothing external notices if this host or the worker dies.</span>
                  : <span>Not configured (optional outside production).</span>}
              </div>
              <div>
                <strong>Encryption-key escrow</strong>{" "}
                {posture.keyEscrow.acknowledged ? (
                  <span>
                    Confirmed by {posture.keyEscrow.acknowledgedBy} on {posture.keyEscrow.acknowledgedAt ? new Date(posture.keyEscrow.acknowledgedAt).toLocaleString() : "?"}{posture.keyEscrow.note ? ` (${posture.keyEscrow.note})` : ""}.{" "}
                    <Button variant="secondary" size="sm" onClick={() => void run(() => api("/api/system/key-escrow", "DELETE"), "Escrow confirmation withdrawn.")}>Withdraw (e.g. after rotating the key)</Button>
                  </span>
                ) : (
                  <form onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/system/key-escrow", "POST", { confirm: true, note }), "Escrow recorded."); }} style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
                    <p className={posture.production ? "banner banner-critical" : undefined} role="alert" style={{ margin: 0 }}>MONITOR_ENCRYPTION_KEY is not confirmed as escrowed. If it is lost, all stored SMTP, webhook and agent secrets become unrecoverable.</p>
                    <div className="field"><Label htmlFor="escrow-note">Where is it stored? <span className="hint">(location only — never paste the key)</span></Label><Input id="escrow-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="e.g. company password vault, item 'Sutra encryption key'" /></div>
                    <label style={{ fontSize: 13 }}><input type="checkbox" checked={confirmEscrow} onChange={(e) => setConfirmEscrow(e.target.checked)} /> I confirm the key is stored securely, separately from this server.</label>
                    <div><Button variant="primary" type="submit" disabled={!confirmEscrow}>Record escrow confirmation</Button></div>
                  </form>
                )}
              </div>
              <div>
                <strong>Require two-factor for administrators</strong>{" "}
                <span>{posture.mfa.enforceAdmins ? "On." : "Off."}</span>{" "}
                <Button variant="secondary" size="sm" onClick={() => void run(() => api("/api/system/mfa-policy", "PUT", { enforceAdmins: !posture.mfa.enforceAdmins }), posture.mfa.enforceAdmins ? "Enforcement turned off." : "Enforcement turned on: admins without MFA must enroll at next request.")}>
                  {posture.mfa.enforceAdmins ? "Turn off" : "Turn on"}
                </Button>
                {!posture.mfa.enforceAdmins && <span className="hint"> Enroll yourself first under Profile.</span>}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><h2>Data retention</h2></CardHeader>
        <CardContent>
          {retention && (
            <form onSubmit={saveRetention} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {Object.entries(retention.meta).map(([key, m]) => (
                <div key={key} className="field" style={{ display: "grid", gridTemplateColumns: "minmax(200px,1fr) 110px 1fr", gap: 10, alignItems: "center" }}>
                  <Label htmlFor={`ret-${key}`}>{m.label}</Label>
                  <Input id={`ret-${key}`} type="number" min={m.min} max={m.max} step={1} value={draft[key] ?? ""} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} required />
                  <span className="hint">days (default {retention.defaults[key]}, {m.min}–{m.max}){m.help ? ` · ${m.help}` : ""}</span>
                </div>
              ))}
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Button variant="primary" type="submit">Save retention</Button>
                <Button variant="secondary" type="button" onClick={() => void run(() => api("/api/system/retention", "PUT", { overrides: {} }), "Restored defaults.")}>Restore defaults</Button>
                {retention.updatedAt && <span className="hint">Last changed {new Date(retention.updatedAt).toLocaleString()} by {retention.updatedBy ?? "unknown"}</span>}
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><h2>Storage usage</h2></CardHeader>
        <CardContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {storage && (
            <>
              <p style={{ margin: 0 }}>Database size: <strong>{fmtBytes(storage.databaseBytes)}</strong> · check results ingested: {storage.checkResults.ingestedLastHour.toLocaleString()} in the last hour, {storage.checkResults.ingestedLast24h.toLocaleString()} in 24 h.</p>
              <table className="table" style={{ width: "100%" }}>
                <thead><tr><th align="left">Table</th><th align="right">Size</th><th align="right">Est. rows</th></tr></thead>
                <tbody>{storage.tables.map((t) => <tr key={t.name}><td>{t.name}</td><td align="right">{fmtBytes(t.bytes)}</td><td align="right">{t.estRows.toLocaleString()}</td></tr>)}</tbody>
              </table>
              {storage.checkResults.partitions.length > 0 && (
                <>
                  <h3 style={{ margin: 0, fontSize: 14 }}>check_results growth by day</h3>
                  <table className="table" style={{ width: "100%" }}>
                    <thead><tr><th align="left">Day</th><th align="right">Size</th><th align="right">Est. rows</th></tr></thead>
                    <tbody>{storage.checkResults.partitions.map((p) => <tr key={p.name}><td>{p.day ?? p.name}</td><td align="right">{fmtBytes(p.bytes)}</td><td align="right">{p.estRows.toLocaleString()}</td></tr>)}</tbody>
                  </table>
                </>
              )}
              <div><Button variant="secondary" size="sm" onClick={() => void load()}>Refresh</Button></div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><h2>Audit-log export</h2></CardHeader>
        <CardContent style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
          <div className="field"><Label htmlFor="exp-from">From</Label><Input id="exp-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field"><Label htmlFor="exp-to">To (inclusive)</Label><Input id="exp-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <div className="field"><Label htmlFor="exp-fmt">Format</Label>
            <select id="exp-fmt" value={format} onChange={(e) => setFormat(e.target.value as "csv" | "json")}><option value="csv">CSV</option><option value="json">JSON</option></select>
          </div>
          <a className="btn btn-primary" href={exportHref} download>Download</a>
          <span className="hint">Max 366 days and 100,000 rows per export. Each export is itself recorded in the audit log.</span>
        </CardContent>
      </Card>
    </div>
  );
}
