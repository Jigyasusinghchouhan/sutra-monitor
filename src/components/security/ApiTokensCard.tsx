"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { CardContent, CardHeader } from "@/components/ui/card";

type Token = { id: string; name: string; prefix: string; scope: "read" | "write"; expiresAt: string | null; lastUsedAt: string | null; lastUsedIp: string | null; revokedAt: string | null; createdAt: string };
const fmt = (s: string | null) => (s ? new Date(s).toLocaleString() : "never");

/** Personal API tokens: create (shown once), list, revoke. Use as `Authorization: Bearer <token>` against /api (see docs/API.md). */
export function ApiTokensCard() {
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "write">("read");
  const [days, setDays] = useState("90");
  const [created, setCreated] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch("/api/me/tokens");
    if (r.ok) setTokens(((await r.json()) as { tokens: Token[] }).tokens);
    else setMessage({ tone: "critical", text: "Could not load API tokens." });
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMessage(null); setCreated(null);
    try {
      const r = await fetch("/api/me/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, scope, expiresInDays: days ? Number(days) : null }) });
      const j = await r.json().catch(() => ({})) as { token?: string; error?: string };
      if (!r.ok || !j.token) { setMessage({ tone: "critical", text: j.error ?? "Could not create the token." }); return; }
      setCreated(j.token); setName(""); await load();
    } catch { setMessage({ tone: "critical", text: "Could not reach the server." }); } finally { setBusy(false); }
  }

  async function revoke(t: Token) {
    if (!window.confirm(`Revoke "${t.name}"? Anything using it stops working immediately.`)) return;
    setMessage(null);
    const r = await fetch(`/api/me/tokens/${t.id}`, { method: "DELETE" });
    if (r.ok) { setMessage({ tone: "good", text: "Token revoked." }); await load(); }
    else setMessage({ tone: "critical", text: ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Could not revoke the token." });
  }

  return (
    <section className="card">
      <CardHeader><h2>API tokens</h2></CardHeader>
      <CardContent style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p style={{ margin: 0, fontSize: 13 }}>
          Tokens let scripts call the API as you, with your role at most. <strong>Read</strong> covers monitoring data and the audit log; <strong>Write</strong> adds servers, checks, incidents and maintenance.
          Send <code>Authorization: Bearer &lt;token&gt;</code>. Treat a token like a password.
        </p>
        {created && (
          <div role="alert" style={{ border: "1px solid var(--line, #ddd)", borderRadius: 8, padding: 10, fontSize: 12 }}>
            <strong>Copy your new token now. It will not be shown again.</strong>
            <Input readOnly value={created} onFocus={(e) => e.currentTarget.select()} style={{ marginTop: 6, fontFamily: "monospace" }} aria-label="New API token" />
          </div>
        )}
        <form onSubmit={create} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }}>
          <div className="field"><Label htmlFor="tok-name">Name</Label><Input id="tok-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder="e.g. CI exporter" /></div>
          <div className="field"><Label htmlFor="tok-scope">Scope</Label>
            <NativeSelect id="tok-scope" value={scope} onChange={(e) => setScope(e.target.value as "read" | "write")}><option value="read">Read</option><option value="write">Write</option></NativeSelect></div>
          <div className="field"><Label htmlFor="tok-days">Expires in (days)</Label><Input id="tok-days" type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} placeholder="never" style={{ width: 110 }} /></div>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? "Creating…" : "Create token"}</Button>
        </form>
        {message && <p role="status" style={{ margin: 0, fontSize: 12, color: message.tone === "good" ? "var(--good-text)" : "var(--critical-text)" }}>{message.text}</p>}
        {tokens === null ? <p style={{ margin: 0, fontSize: 12 }}>Loading…</p> : tokens.length === 0 ? <p style={{ margin: 0, fontSize: 12 }}>No tokens yet.</p> : (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
            {tokens.map((t) => {
              const expired = t.expiresAt !== null && new Date(t.expiresAt) < new Date();
              const state = t.revokedAt ? "revoked" : expired ? "expired" : "active";
              return (
                <li key={t.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12, opacity: state === "active" ? 1 : 0.6 }}>
                  <span>
                    <strong>{t.name}</strong> <code>{t.prefix}…</code> · {t.scope} · {state}<br />
                    Created {fmt(t.createdAt)} · expires {t.expiresAt ? fmt(t.expiresAt) : "never"} · last used {fmt(t.lastUsedAt)}{t.lastUsedIp ? ` from ${t.lastUsedIp}` : ""}
                  </span>
                  {state === "active" && <Button variant="secondary" onClick={() => void revoke(t)}>Revoke</Button>}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </section>
  );
}
