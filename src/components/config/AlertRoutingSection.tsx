"use client";

import { useCallback, useEffect, useState } from "react";
import { ToggleSwitch } from "@/components/ToggleSwitch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { api } from "@/lib/api-client";
import IntegrationsSection from "@/components/config/IntegrationsSection";
import { CHANNEL_KINDS, CHANNEL_LABEL, type ChannelKind } from "@/lib/notification-channel-kinds";

type Channel = { id: string; kind: ChannelKind; name: string; enabled: boolean; policyOnly: boolean; signed: boolean; targetHint: string | null };
type Step = { delayMinutes: number; channelId: string | null; scheduleId?: string | null };
type ScheduleOpt = { id: string; name: string };
type Policy = { id: string; name: string; enabled: boolean; serverId: string | null; serverName: string | null; steps: Array<Step & { order: number; channelName: string; kind: ChannelKind }> };
type ServerOpt = { id: string; name: string };

async function call(method: string, url: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => null);
  return { ok: response.ok, data };
}

/** Extra channels (Slack / Teams webhook / PagerDuty / signed webhook / Google Chat / Email), alert grouping window and escalation policies. */
export default function AlertRoutingSection() {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [servers, setServers] = useState<ServerOpt[]>([]);
  const [schedules, setSchedules] = useState<ScheduleOpt[]>([]);
  const [groupWindow, setGroupWindow] = useState("0");
  const [message, setMessage] = useState("");
  // new channel form
  const [kind, setKind] = useState<ChannelKind>("slack");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [signingSecret, setSigningSecret] = useState("");
  const [policyOnly, setPolicyOnly] = useState(false);
  // new policy form
  const [policyName, setPolicyName] = useState("");
  const [policyServer, setPolicyServer] = useState("");
  const [steps, setSteps] = useState<Array<{ delayMinutes: string; channelId: string }>>([{ delayMinutes: "0", channelId: "" }]);

  const load = useCallback(async () => {
    try {
      const [c, p, g, list, oc] = await Promise.all([fetch("/api/notification-channels"), fetch("/api/escalation-policies"), fetch("/api/notifications/grouping"), api.servers(), fetch("/api/on-call")]);
      if (oc.ok) setSchedules(((await oc.json()) as { schedules: ScheduleOpt[] }).schedules.map((s) => ({ id: s.id, name: s.name })));
      if (c.ok) setChannels(((await c.json()) as { channels: Channel[] }).channels);
      if (p.ok) setPolicies(((await p.json()) as { policies: Policy[] }).policies);
      if (g.ok) setGroupWindow(String(((await g.json()) as { groupWindowSeconds: number }).groupWindowSeconds));
      setServers(list.map((x) => ({ id: x.id, name: x.name })));
    } catch { setMessage("Could not load alert routing."); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<{ ok: boolean; data: Record<string, unknown> | null }>, success: string) {
    setMessage("");
    const result = await action();
    setMessage(result.ok ? success : String(result.data?.error ?? "Request failed."));
    if (result.ok) await load();
    return result.ok;
  }

  async function addChannel() {
    const done = await run(() => call("POST", "/api/notification-channels", { kind, name, target: kind === "web_push" ? "devices" : target, signingSecret: kind === "webhook" ? signingSecret : undefined, policyOnly }), "Channel added.");
    if (done) { setName(""); setTarget(""); setSigningSecret(""); setPolicyOnly(false); }
  }

  async function testChannel(id: string) {
    setMessage("Sending test…");
    const result = await call("POST", `/api/notification-channels/${id}/test`);
    setMessage(result.ok ? "Test message accepted by the channel." : `Test failed: ${String(result.data?.error ?? "unknown error")}`);
  }

  async function addPolicy() {
    const done = await run(() => call("POST", "/api/escalation-policies", {
      name: policyName, serverId: policyServer || null,
      steps: steps.map((s) => (s.channelId.startsWith("oncall:") ? { delayMinutes: Number(s.delayMinutes), scheduleId: s.channelId.slice(7) } : { delayMinutes: Number(s.delayMinutes), channelId: s.channelId })),
    }), "Escalation policy added.");
    if (done) { setPolicyName(""); setPolicyServer(""); setSteps([{ delayMinutes: "0", channelId: "" }]); }
  }

  const usable = channels.filter((c) => c.enabled);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 16 }}>
      <div role="status" style={{ color: "var(--text-secondary)", fontSize: 12 }}>{message}</div>

      <Card>
        <CardHeader><h2>More channels: Slack, Teams, PagerDuty, Google Chat, Email, webhooks</h2></CardHeader>
        <CardContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ color: "var(--text-faint)", fontSize: 12.5, margin: 0 }}>
            URLs and keys are stored encrypted and never shown again; only a short hint is displayed. A <em>policy-only</em> channel receives nothing automatically, only what an escalation policy sends to it.
          </p>
          {channels.length === 0 && <p style={{ fontSize: 12.5, margin: 0 }}>No extra channels yet.</p>}
          {channels.map((c) => (
            <div key={c.id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
              <strong style={{ minWidth: 150 }}>{c.name}</strong>
              <span>{CHANNEL_LABEL[c.kind]}{c.signed ? " (signed)" : ""}</span>
              <span className="mono" style={{ color: "var(--text-faint)" }}>{c.targetHint ?? "unreadable (check MONITOR_ENCRYPTION_KEY)"}</span>
              {c.policyOnly && <span style={{ color: "var(--text-faint)" }}>policy-only</span>}
              <ToggleSwitch checked={c.enabled} label={`Enable ${c.name}`} onChange={(next) => void run(() => call("PATCH", `/api/notification-channels/${c.id}`, { enabled: next }), next ? "Channel enabled." : "Channel disabled.")} />
              <Button type="button" variant="secondary" size="sm" onClick={() => void testChannel(c.id)}>Send test</Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => { if (window.confirm(`Delete channel "${c.name}"? Escalation steps that use it are removed too.`)) void run(() => call("DELETE", `/api/notification-channels/${c.id}`), "Channel deleted."); }}>Delete</Button>
            </div>
          ))}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            <div className="field"><Label>Type</Label>
              <NativeSelect value={kind} onChange={(e) => setKind(e.target.value as ChannelKind)}>
                {CHANNEL_KINDS.map((k) => <NativeSelectOption key={k} value={k}>{CHANNEL_LABEL[k]}</NativeSelectOption>)}
              </NativeSelect></div>
            <div className="field"><Label>Name</Label><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. #ops-alerts" /></div>
            {kind === "web_push" ? (
              <div className="field" style={{ minWidth: 280 }}><span style={{ color: "var(--text-faint)", fontSize: 11.5 }}>Sends to every device that enabled notifications on its Profile page. Needs MONITOR_VAPID_* keys (docs/MOBILE.md).</span></div>
            ) : kind === "email" ? (
              <div className="field" style={{ minWidth: 280 }}><Label>Recipients (1 to 20, separated by commas or new lines)</Label>
                <textarea className="input" rows={2} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="oncall@example.com, team@example.com" style={{ width: "100%" }} />
                <span style={{ color: "var(--text-faint)", fontSize: 11.5 }}>Sent through the SMTP server configured under Settings &gt; Notifications.</span></div>
            ) : (
              <div className="field" style={{ minWidth: 280 }}><Label>{kind === "pagerduty" ? "Events API v2 routing key" : kind === "google_chat" ? "Google Chat webhook URL (https://chat.googleapis.com/…)" : "Webhook URL (https)"}</Label>
                <Input type="password" autoComplete="off" value={target} onChange={(e) => setTarget(e.target.value)} /></div>
            )}
            {kind === "webhook" && <div className="field"><Label>Signing secret (16+ chars)</Label><Input type="password" autoComplete="off" value={signingSecret} onChange={(e) => setSigningSecret(e.target.value)} /></div>}
            <Label style={{ display: "flex", alignItems: "center", gap: 6 }}><input type="checkbox" checked={policyOnly} onChange={(e) => setPolicyOnly(e.target.checked)} /> Policy-only</Label>
            <Button type="button" variant="primary" size="sm" onClick={() => void addChannel()}>Add channel</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><h2>Alert grouping</h2></CardHeader>
        <CardContent style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
          <div className="field">
            <Label>Hold new alerts for N seconds so related failures on one server leave as a single message (0 = off)</Label>
            <Input style={{ width: 120 }} type="number" min={0} max={3600} value={groupWindow} onChange={(e) => setGroupWindow(e.target.value)} />
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={() => void run(() => call("PUT", "/api/notifications/grouping", { groupWindowSeconds: Number(groupWindow) }), "Grouping window saved.")}>Save</Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><h2>Escalation policies</h2></CardHeader>
        <CardContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ color: "var(--text-faint)", fontSize: 12.5, margin: 0 }}>
            Each step notifies a channel N minutes after the incident opens. Step 0 fires immediately; later steps fire only while nobody has acknowledged the incident. A server-specific policy overrides the default one for that server.
          </p>
          {policies.length === 0 && <p style={{ fontSize: 12.5, margin: 0 }}>No escalation policies yet.</p>}
          {policies.map((p) => (
            <div key={p.id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
              <strong style={{ minWidth: 150 }}>{p.name}</strong>
              <span>{p.serverName ? `Server: ${p.serverName}` : "Default (all servers)"}</span>
              <span style={{ color: "var(--text-faint)" }}>{p.steps.map((s) => `${s.delayMinutes === 0 ? "now" : `+${s.delayMinutes}m`} → ${s.channelName}`).join("  ·  ")}</span>
              <ToggleSwitch checked={p.enabled} label={`Enable ${p.name}`} onChange={(next) => void run(() => call("PUT", `/api/escalation-policies/${p.id}`, { enabled: next }), next ? "Policy enabled." : "Policy disabled.")} />
              <Button type="button" variant="secondary" size="sm" onClick={() => { if (window.confirm(`Delete policy "${p.name}"?`)) void run(() => call("DELETE", `/api/escalation-policies/${p.id}`), "Policy deleted."); }}>Delete</Button>
            </div>
          ))}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <div className="field"><Label>Policy name</Label><Input value={policyName} onChange={(e) => setPolicyName(e.target.value)} placeholder="e.g. Production on-call" /></div>
              <div className="field"><Label>Applies to</Label>
                <NativeSelect value={policyServer} onChange={(e) => setPolicyServer(e.target.value)}>
                  <NativeSelectOption value="">Default (all servers)</NativeSelectOption>
                  {servers.map((s) => <NativeSelectOption key={s.id} value={s.id}>{s.name}</NativeSelectOption>)}
                </NativeSelect></div>
            </div>
            {steps.map((s, i) => (
              <div key={i} style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
                <div className="field"><Label>Step {i + 1}: after (minutes)</Label>
                  <Input style={{ width: 100 }} type="number" min={0} max={1440} value={s.delayMinutes} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, delayMinutes: e.target.value } : x)))} /></div>
                <div className="field"><Label>Notify</Label>
                  <NativeSelect value={s.channelId} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, channelId: e.target.value } : x)))}>
                    <NativeSelectOption value="">Choose a channel or on-call schedule…</NativeSelectOption>
                    {schedules.map((sc) => <NativeSelectOption key={sc.id} value={`oncall:${sc.id}`}>On call: {sc.name}</NativeSelectOption>)}
                    {usable.map((c) => <NativeSelectOption key={c.id} value={c.id}>{c.name} ({CHANNEL_LABEL[c.kind]})</NativeSelectOption>)}
                  </NativeSelect></div>
                {steps.length > 1 && <Button type="button" variant="secondary" size="sm" onClick={() => setSteps(steps.filter((_, j) => j !== i))}>Remove step</Button>}
              </div>
            ))}
            <div style={{ display: "flex", gap: 10 }}>
              <Button type="button" variant="secondary" size="sm" disabled={steps.length >= 20} onClick={() => setSteps([...steps, { delayMinutes: String(Number(steps[steps.length - 1]?.delayMinutes ?? 0) + 15), channelId: "" }])}>Add step</Button>
              <Button type="button" variant="primary" size="sm" onClick={() => void addPolicy()}>Create policy</Button>
            </div>
          </div>
        </CardContent>
      </Card>
      <IntegrationsSection />
    </div>
  );
}
