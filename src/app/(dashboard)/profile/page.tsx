"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CriticalAlertSettings } from "@/components/features/f09-alert-signal";
import { MyAlerts } from "@/components/features/f14-alert-prefs/MyAlerts";
import { legacyGet } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CardHeader, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { MfaCard } from "@/components/security/MfaCard";
import { PushNotificationsCard } from "@/components/pwa/PushNotificationsCard";
import { ApiTokensCard } from "@/components/security/ApiTokensCard";
import { ThemeToggle } from "@/components/features/f12-theme/ThemeToggle";

type Me = { id: string; email: string; role: string };

export default function ProfilePage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [message, setMessage] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { legacyGet<{ admin: Me }>("/auth/me").then((p) => setMe(p.admin)).catch((e) => setError(e instanceof Error ? e.message : "Could not load your account.")); }, []);

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (next.length < 12) { setMessage({ tone: "critical", text: "New password must be at least 12 characters." }); return; }
    if (next !== confirmPw) { setMessage({ tone: "critical", text: "The new passwords do not match." }); return; }
    setSaving(true);
    try {
      const r = await fetch("/api/auth/change-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword: current, newPassword: next }) });
      const body = await r.json().catch(() => null) as { error?: string } | null;
      if (r.ok) { setMessage({ tone: "good", text: "Password changed. Other sessions were signed out." }); setCurrent(""); setNext(""); setConfirmPw(""); }
      else setMessage({ tone: "critical", text: body?.error ?? "Could not change the password." });
    } finally { setSaving(false); }
  }

  async function signOut() { await fetch("/api/auth/logout", { method: "POST" }); router.push("/login"); }

  return (
    <div className="page">
      <div className="page-head"><div><h1>User Profile</h1><p>Your account and session.</p></div><div className="page-actions"><ThemeToggle showLabels /><Button variant="secondary" onClick={() => void signOut()}>Sign out</Button></div></div>
      {error && <div className="banner banner-critical" role="alert">{error}</div>}
      <div className="grid-2" style={{ alignItems: "start" }}>
        <section className="card">
          <CardHeader><h2>Account</h2></CardHeader>
          <CardContent>
            <dl className="kv-list">
              <dt>Email</dt><dd>{me?.email ?? "…"}</dd>
              <dt>Role</dt><dd style={{ textTransform: "capitalize" }}>{me?.role ?? "…"}</dd>
              <dt>Session</dt><dd>Signed in on this browser{typeof navigator !== "undefined" ? ` · ${navigator.platform || "unknown platform"}` : ""}</dd>
              <dt>Time zone</dt><dd>{Intl.DateTimeFormat().resolvedOptions().timeZone}</dd>
            </dl>
          </CardContent>
        </section>
        <form className="card" onSubmit={changePassword}>
          <CardHeader><h2>Change password</h2></CardHeader>
          <CardContent style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="field"><Label htmlFor="pw-cur">Current password</Label><Input id="pw-cur" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></div>
            <div className="field"><Label htmlFor="pw-new">New password <span className="hint">(at least 12 characters)</span></Label><Input id="pw-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={12} /></div>
            <div className="field"><Label htmlFor="pw-conf">Confirm new password</Label><Input id="pw-conf" type="password" autoComplete="new-password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} required /></div>
            {message && <p role="status" style={{ margin: 0, fontSize: 12, color: message.tone === "good" ? "var(--good-text)" : "var(--critical-text)" }}>{message.text}</p>}
            <div><Button variant="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Change password"}</Button></div>
          </CardContent>
        </form>
        <MfaCard />
        <PushNotificationsCard />
        <ApiTokensCard />
        <MyAlerts />
      </div>
      <CriticalAlertSettings />
    </div>
  );
}
