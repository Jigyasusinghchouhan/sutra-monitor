"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { StatusBadge } from "@/components/ui";
import { copyText, fmtDateTime } from "@/lib/ui-format";

type Key = { id: string; label: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };
type Envelope<T> = { success?: boolean; data?: T; message?: string | null };

/** TV kiosk keys: one link per wall display that signs it in read-only and renews itself, so it never hits the login page. */
export default function KioskSection() {
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [label, setLabel] = useState("");
  const [created, setCreated] = useState<{ label: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const res = await fetch("/api/kiosk-keys", { cache: "no-store" });
    if (!res.ok) { setKeys([]); if (res.status !== 403) setError("Could not load kiosk keys."); return; }
    const body = await res.json() as Envelope<{ keys: Key[] }>;
    setKeys(body.data?.keys ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(""); setCopied(false);
    const res = await fetch("/api/kiosk-keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label }) });
    const body = await res.json().catch(() => ({})) as Envelope<{ label: string; url: string }>;
    if (!res.ok || !body.data) { setError(body.message ?? "Could not create the key."); return; }
    setCreated({ label: body.data.label, url: body.data.url });
    setLabel("");
    void load();
  }

  async function revoke(k: Key) {
    if (!window.confirm(`Revoke "${k.label}"? That TV will stop signing in once its current session ends.`)) return;
    const res = await fetch(`/api/kiosk-keys/${k.id}`, { method: "DELETE" });
    if (!res.ok) setError("Could not revoke the key."); else void load();
  }

  return (
    <Card style={{ marginTop: 16 }}>
      <CardHeader><h2>TV kiosk</h2></CardHeader>
      <CardContent>
        <p style={{ color: "var(--text-secondary)", fontSize: 12.5, margin: "0 0 12px" }}>
          Open the link once on a wall display and it stays signed in (read-only), renewing itself, so the TV never shows the login page.
          Create one key per TV so you can revoke a single one.
        </p>
        <form onSubmit={create} style={{ display: "flex", gap: 8, marginBottom: 12, maxWidth: 520 }}>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label, e.g. NOC wall" maxLength={80} required />
          <Button type="submit" variant="primary" size="sm">Create key</Button>
        </form>
        {error && <div style={{ color: "var(--critical-text)", fontSize: 12, marginBottom: 8 }}>{error}</div>}
        {created && (
          <div className="banner banner-warning" role="status" style={{ display: "block", marginBottom: 12 }}>
            <strong>Copy this link now — it is shown only once.</strong> Open it on the TV: <em>{created.label}</em>
            <pre className="mono code-block" style={{ marginTop: 8, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{created.url}</pre>
            <Button type="button" variant="secondary" size="sm" onClick={async () => { if (await copyText(created.url)) setCopied(true); }}>{copied ? "Copied" : "Copy link"}</Button>
            <Button type="button" variant="ghost" size="sm" style={{ marginLeft: 8 }} onClick={() => setCreated(null)}>Done</Button>
          </div>
        )}
        <div className="table-wrap" style={{ border: "none", borderRadius: 0 }}>
          <Table variant="Sutra">
            <TableHeader><TableRow><TableHead>Label</TableHead><TableHead>Status</TableHead><TableHead>Created</TableHead><TableHead>Last used</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {(keys ?? []).length === 0 && <TableRow><TableCell colSpan={5} style={{ color: "var(--text-faint)" }}>{keys === null ? "Loading…" : "No kiosk keys yet."}</TableCell></TableRow>}
              {(keys ?? []).map((k) => (
                <TableRow key={k.id}>
                  <TableCell><span className="cell-title">{k.label}</span></TableCell>
                  <TableCell><StatusBadge status={k.revokedAt ? "unknown" : "good"} label={k.revokedAt ? "Revoked" : "Active"} /></TableCell>
                  <TableCell className="mono">{fmtDateTime(k.createdAt)}</TableCell>
                  <TableCell className="mono">{k.lastUsedAt ? fmtDateTime(k.lastUsedAt) : "never"}</TableCell>
                  <TableCell>{!k.revokedAt && <Button type="button" variant="danger" size="sm" onClick={() => void revoke(k)}>Revoke</Button>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}
