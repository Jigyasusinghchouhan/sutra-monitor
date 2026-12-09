"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CardContent, CardHeader } from "@/components/ui/card";

type Status = { enrolled: boolean; pendingEnrollment: boolean; enabledAt: string | null; recoveryCodesLeft: number; enforcedForAdmins: boolean; role: string };

/** Own two-factor (TOTP) enrollment: start -> add the secret to an authenticator app -> confirm one code -> save recovery codes. */
export function MfaCard({ onEnabled }: { onEnabled?: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string; qrSvg: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [message, setMessage] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch("/api/me/mfa");
    if (r.ok) setStatus(await r.json() as Status);
    else setMessage({ tone: "critical", text: "Could not load two-factor status." });
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function call(method: string, body?: unknown) {
    setBusy(true); setMessage(null);
    try {
      const r = await fetch("/api/me/mfa", { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      const json = await r.json().catch(() => ({})) as Record<string, unknown>;
      if (!r.ok) { setMessage({ tone: "critical", text: String(json.error ?? "Request failed.") }); return null; }
      return json;
    } catch { setMessage({ tone: "critical", text: "Could not reach the server." }); return null; } finally { setBusy(false); }
  }

  async function begin() { const j = await call("POST"); if (j) setSetup({ secret: String(j.secret), otpauthUri: String(j.otpauthUri), qrSvg: String(j.qrSvg) }); }
  async function activate(e: FormEvent) {
    e.preventDefault();
    const j = await call("PUT", { code });
    if (j) { setRecovery(j.recoveryCodes as string[]); setSetup(null); setCode(""); await load(); onEnabled?.(); }
  }
  async function disable(e: FormEvent) {
    e.preventDefault();
    const j = await call("DELETE", { password });
    if (j) { setPassword(""); setMessage({ tone: "good", text: "Two-factor authentication disabled." }); await load(); }
  }

  if (!status) return <section className="card"><CardContent>{message?.text ?? "Loading…"}</CardContent></section>;
  if (status.role !== "admin") return null;

  return (
    <section className="card">
      <CardHeader><h2>Two-factor authentication</h2></CardHeader>
      <CardContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {status.enforcedForAdmins && !status.enrolled && <p className="banner banner-critical" role="alert" style={{ margin: 0 }}>Two-factor authentication is required for administrators. Set it up to continue.</p>}
        {recovery && (
          <div role="status">
            <p style={{ margin: "0 0 6px", fontWeight: 600 }}>Save these recovery codes now. Each works once; they will not be shown again.</p>
            <pre style={{ margin: 0, padding: 10, background: "var(--surface-2, #f4f4f5)", borderRadius: 6, userSelect: "all" }}>{recovery.join("\n")}</pre>
          </div>
        )}
        {status.enrolled && !setup && (
          <>
            <p style={{ margin: 0, fontSize: 13 }}>Enabled{status.enabledAt ? ` on ${new Date(status.enabledAt).toLocaleDateString()}` : ""}. Recovery codes left: {status.recoveryCodesLeft}.</p>
            {!status.enforcedForAdmins && (
              <form onSubmit={disable} style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                <div className="field"><Label htmlFor="mfa-pw">Password to disable</Label><Input id="mfa-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></div>
                <Button variant="danger" type="submit" disabled={busy}>Disable</Button>
              </form>
            )}
          </>
        )}
        {!status.enrolled && !setup && (
          <div><Button variant="primary" onClick={() => void begin()} disabled={busy}>{status.pendingEnrollment ? "Restart setup" : "Set up authenticator app"}</Button></div>
        )}
        {setup && (
          <form onSubmit={activate} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 13 }}>Scan this QR code with your authenticator app (Google Authenticator, 1Password, Authy...), then enter the 6-digit code it shows.</p>
            {/* Generated locally on the server as an SVG; the secret never leaves this app. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(setup.qrSvg)}`}
              alt="QR code for adding Sutra Monitor to your authenticator app"
              width={240}
              height={240}
              style={{ alignSelf: "center", background: "#fff", borderRadius: 6, border: "1px solid var(--border, #d4d4d8)" }}
            />
            <details>
              <summary style={{ cursor: "pointer", fontSize: 13 }}>Can&apos;t scan? Enter the key manually</summary>
              <p style={{ margin: "8px 0 4px", fontSize: 12, color: "var(--text-faint)" }}>Add an account with this key (time-based, 6 digits):</p>
              <code style={{ userSelect: "all", fontSize: 15, wordBreak: "break-all" }}>{setup.secret}</code>
            </details>
            <div className="field"><Label htmlFor="mfa-code">Enter the 6-digit code to confirm</Label><Input id="mfa-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required /></div>
            <div><Button variant="primary" type="submit" disabled={busy || code.length !== 6}>Activate</Button></div>
          </form>
        )}
        {message && <p role="status" style={{ margin: 0, fontSize: 12, color: message.tone === "good" ? "var(--good-text)" : "var(--critical-text)" }}>{message.text}</p>}
      </CardContent>
    </section>
  );
}
