"use client";

import { FormEvent, useEffect, useState } from "react";
import { AlertSubscribers } from "@/components/features/f14-alert-prefs/AlertSubscribers";
import { ToggleSwitch } from "@/components/ToggleSwitch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertPreviewPanel } from "@/components/features/f15-preview";

export default function NotificationSettingsSection() {
  const [teamsWebhook, setTeamsWebhook] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [smtpFrom, setSmtpFrom] = useState("");
  const [smtpTo, setSmtpTo] = useState("");
  const [powerAutomateUrl, setPowerAutomateUrl] = useState("");
  const [notificationRepeatMinutes, setNotificationRepeatMinutes] = useState("0");
  const [flappingCooldownMinutes, setFlappingCooldownMinutes] = useState("0");
  const [escalationTeamsWebhook, setEscalationTeamsWebhook] = useState("");
  const [escalationAfterMinutes, setEscalationAfterMinutes] = useState("15");
  const [powerAutomateEnabled, setPowerAutomateEnabled] = useState(true);
  const [escalationEnabled, setEscalationEnabled] = useState(true);
  const [message, setMessage] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResults, setTestResults] = useState<{ channel: string; ok: boolean; error?: string }[] | null>(null);
  const [channelHealth, setChannelHealth] = useState<{ channel: string; healthy: boolean; consecutiveFailures: number; lastAttemptAt: string | null; lastError: string | null }[]>([]);
  const [configured, setConfigured] = useState({ teams: false, smtp: false, smtpTo: false, powerAutomate: false, escalation: false });

  function loadSettings() {
    return fetch("/api/notifications/settings").then((r) => r.json()).then((payload) => {
      const settings = payload.settings;
      if (settings) {
        setSmtpPort(String(settings.smtpPort ?? 587)); setSmtpSecure(Boolean(settings.smtpSecure)); setSmtpFrom(settings.smtpFrom ?? "");
        setNotificationRepeatMinutes(String(settings.notificationRepeatMinutes ?? 0));
        setFlappingCooldownMinutes(String(settings.flappingCooldownMinutes ?? 0));
        setEscalationAfterMinutes(String(settings.escalationAfterMinutes ?? 15));
        setPowerAutomateEnabled(settings.powerAutomateEnabled !== false); setEscalationEnabled(settings.escalationEnabled !== false);
        setConfigured({ teams: Boolean(settings.teamsConfigured), smtp: Boolean(settings.smtpConfigured), smtpTo: Boolean(settings.smtpToConfigured), powerAutomate: Boolean(settings.powerAutomateConfigured), escalation: Boolean(settings.escalationConfigured) });
      }
    }).catch(() => setMessage("Could not load settings."));
  }

  useEffect(() => {
    loadSettings();
    fetch("/api/notifications/health").then((r) => r.json()).then((p) => { if (p.channels) setChannelHealth(p.channels); }).catch(() => undefined);
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setMessage("");
    const response = await fetch("/api/notifications/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ teamsWebhook, smtpHost, smtpPort: Number(smtpPort), smtpSecure, smtpUser, smtpPassword, smtpFrom, smtpTo, powerAutomateUrl, notificationRepeatMinutes: Number(notificationRepeatMinutes), flappingCooldownMinutes: Number(flappingCooldownMinutes), escalationTeamsWebhook, escalationAfterMinutes: Number(escalationAfterMinutes) , powerAutomateEnabled, escalationEnabled}) });
    setMessage(response.ok ? "Saved securely." : "Could not save.");
    if (response.ok) {
      setTeamsWebhook(""); setSmtpPassword(""); setPowerAutomateUrl(""); setSmtpHost(""); setSmtpUser(""); setSmtpTo(""); setEscalationTeamsWebhook("");
      await loadSettings();
    }
  }

  function configuredBadge(isConfigured: boolean) {
    return <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: isConfigured ? "var(--good-text)" : "var(--text-faint)" }}>{isConfigured ? "✓ Configured" : "Not configured"}</span>;
  }

  async function sendTest() {
    setTesting(true); setTestResults(null);
    const response = await fetch("/api/notifications/test", { method: "POST" });
    const payload = await response.json().catch(() => null);
    setTesting(false);
    if (payload?.results) setTestResults(payload.results);
  }

  return (
            <form onSubmit={save} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <Card>
                <CardHeader><h2>Microsoft Teams</h2></CardHeader>
                <CardContent className="field"><Label>Incoming webhook URL{configuredBadge(configured.teams)}</Label><Input type="url" value={teamsWebhook} onChange={(e) => setTeamsWebhook(e.target.value)} placeholder={configured.teams ? "Configured — leave blank to keep, or paste a new URL to replace" : "Paste your Teams incoming webhook URL"} /></CardContent>
              </Card>
              <Card>
                <CardHeader><h2>Power Automate</h2><ToggleSwitch checked={powerAutomateEnabled} label="Send alerts through Power Automate" onChange={setPowerAutomateEnabled} /></CardHeader>
                {powerAutomateEnabled
                  ? (
                <CardContent className="field"><Label>HTTP trigger URL{configuredBadge(configured.powerAutomate)}</Label><Input type="url" value={powerAutomateUrl} onChange={(e) => setPowerAutomateUrl(e.target.value)} placeholder={configured.powerAutomate ? "Configured — leave blank to keep, or paste a new URL to replace" : "Paste your Power Automate HTTP trigger URL"} /></CardContent>
                  )
                  : <CardContent><p style={{ color: "var(--text-faint)", fontSize: 12.5, margin: 0 }}>Off. No alerts are sent through Power Automate. The saved URL is kept, so turning this on again needs no re-entry. Remember to press Save.</p></CardContent>}
              </Card>
              <Card>
                <CardHeader><h2>SMTP email{configuredBadge(configured.smtp)}</h2></CardHeader>
                <CardContent style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="field"><Label>SMTP host</Label><Input value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder={configured.smtp ? "Configured — leave blank to keep" : "smtp.example.com"} /></div>
                  <div className="form-grid-2">
                    <div className="field"><Label>Port</Label><Input value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} inputMode="numeric" /></div>
                    <Label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 22 }}><Checkbox checked={smtpSecure} onCheckedChange={(checked) => setSmtpSecure(checked === true)} /> TLS enabled</Label>
                  </div>
                  <div className="field"><Label>Username</Label><Input value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} placeholder={configured.smtp ? "Configured — leave blank to keep" : ""} /></div>
                  <div className="field"><Label>Password</Label><Input type="password" value={smtpPassword} onChange={(e) => setSmtpPassword(e.target.value)} placeholder="Leave blank to keep current value" /></div>
                  <div className="field"><Label>From address</Label><Input type="email" value={smtpFrom} onChange={(e) => setSmtpFrom(e.target.value)} placeholder="monitor@example.com" /></div>
                  <div className="field"><Label>Recipients{configuredBadge(configured.smtpTo)}</Label><Input value={smtpTo} onChange={(e) => setSmtpTo(e.target.value)} placeholder={configured.smtpTo ? "Configured — leave blank to keep, or type new recipients to replace" : "team@example.com"} /></div>
                </CardContent>
              </Card>
              <Card>
                <CardHeader><h2>Reminders &amp; cooldown</h2></CardHeader>
                <CardContent style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="field">
                    <Label>Re-notify every N minutes while an incident stays open (0 = never)</Label>
                    <Input style={{ width: 120 }} type="number" min={0} value={notificationRepeatMinutes} onChange={(e) => setNotificationRepeatMinutes(e.target.value)} />
                  </div>
                  <div className="field">
                    <Label>Suppress repeat alerts within N minutes of a recovery — flapping cooldown (0 = never)</Label>
                    <Input style={{ width: 120 }} type="number" min={0} value={flappingCooldownMinutes} onChange={(e) => setFlappingCooldownMinutes(e.target.value)} />
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardHeader><h2>Escalation{configuredBadge(configured.escalation)}</h2><ToggleSwitch checked={escalationEnabled} label="Send escalation messages" onChange={setEscalationEnabled} /></CardHeader>
                {escalationEnabled
                  ? (
                <CardContent style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <p style={{ color: "var(--text-faint)", fontSize: 12, margin: 0 }}>If an incident stays open and unacknowledged this long, send one escalation message to a separate Teams channel — useful for paging a different team than the primary alerts go to.</p>
                  <div className="field"><Label>Escalation webhook URL</Label><Input type="url" value={escalationTeamsWebhook} onChange={(e) => setEscalationTeamsWebhook(e.target.value)} placeholder={configured.escalation ? "Configured — leave blank to keep, or paste a new URL to replace" : "Paste a Teams incoming webhook URL"} /></div>
                  <div className="field">
                    <Label>Escalate after N minutes unacknowledged</Label>
                    <Input style={{ width: 120 }} type="number" min={1} value={escalationAfterMinutes} onChange={(e) => setEscalationAfterMinutes(e.target.value)} />
                  </div>
                </CardContent>
                  )
                  : <CardContent><p style={{ color: "var(--text-faint)", fontSize: 12.5, margin: 0 }}>Off. Unacknowledged incidents are not escalated to a second Teams channel. The saved webhook is kept. Remember to press Save.</p></CardContent>}
              </Card>
              <AlertPreviewPanel />
              <Card>
                <CardHeader><h2>Channel health</h2></CardHeader>
                <CardContent style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 12 }}>
                  {channelHealth.map((c) => (
                    <div key={c.channel} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <span style={{ fontWeight: 700, width: 110 }}>{c.channel === "power_automate" ? "Power Automate" : c.channel === "smtp" ? "SMTP" : "Teams"}</span>
                      <span style={{ color: c.healthy ? "var(--good-text)" : "var(--critical-text)" }}>
                        {c.lastAttemptAt == null ? "No deliveries yet" : c.healthy ? "Healthy" : `Failing — ${c.consecutiveFailures} in a row`}
                      </span>
                      {!c.healthy && c.lastError && <span style={{ color: "var(--text-faint)" }}>&middot; {c.lastError}</span>}
                    </div>
                  ))}
                </CardContent>
              </Card>
              <AlertSubscribers />
              <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 14 }}>
                <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>{message}</span>
                <Button variant="primary" type="submit">Save settings</Button>
              </div>
              <Card>
                <CardHeader><h2>Test delivery</h2></CardHeader>
                <CardContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <p style={{ color: "var(--text-faint)", fontSize: 12, margin: 0 }}>Sends a real test message through whichever channels are currently configured (saved settings, not what&rsquo;s typed above).</p>
                  <div>
                    <Button type="button" variant="secondary" size="sm" disabled={testing} onClick={sendTest}>{testing ? "Sending…" : "Send test notification"}</Button>
                  </div>
                  {testResults && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                      {testResults.map((r) => (
                        <div key={r.channel} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <span style={{ fontWeight: 700, width: 110 }}>{r.channel === "power_automate" ? "Power Automate" : r.channel === "smtp" ? "SMTP" : "Teams"}</span>
                          <span style={{ color: r.ok ? "var(--good-text)" : "var(--critical-text)" }}>{r.ok ? "Sent successfully" : r.error}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </form>
  );
}
