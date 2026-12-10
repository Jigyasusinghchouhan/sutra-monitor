"use client";

import { useCallback, useEffect, useState } from "react";
import { ToggleSwitch } from "@/components/ToggleSwitch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { TICKET_FIELDS, TICKET_KINDS, TICKET_LABEL, TICKET_SEVERITIES, type TicketKind } from "@/lib/ticket-kinds";
import { SOURCE_KINDS, SOURCE_KIND_LABEL, type SourceKind } from "@/lib/alert-source-kinds";

type Integration = { id: string; kind: TicketKind; name: string; enabled: boolean; minSeverity: string; config: Record<string, string>; ticketCount: number; errorCount: number; lastError: string | null };
type Source = { id: string; name: string; kind: SourceKind; enabled: boolean; defaultSeverity: string; snsTopicArn: string | null; tokenPrefix: string; lastReceivedAt: string | null; lastError: string | null; openIncidents: number };

async function call(method: string, url: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { ok: response.ok, data: await response.json().catch(() => null) };
}

/** Outbound ticketing (Jira / GitHub / Linear / ServiceNow) and inbound alert webhooks (Alertmanager / Grafana / generic / AWS SNS). */
export default function IntegrationsSection() {
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [message, setMessage] = useState("");
  const [revealed, setRevealed] = useState<{ name: string; url: string } | null>(null);
  // new ticket integration
  const [tKind, setTKind] = useState<TicketKind>("jira");
  const [tName, setTName] = useState("");
  const [tSeverity, setTSeverity] = useState("warning");
  const [tConfig, setTConfig] = useState<Record<string, string>>({});
  const [tCred, setTCred] = useState<Record<string, string>>({});
  // new alert source
  const [sKind, setSKind] = useState<SourceKind>("alertmanager");
  const [sName, setSName] = useState("");
  const [sSeverity, setSSeverity] = useState("warning");
  const [sTopic, setSTopic] = useState("");

  const load = useCallback(async () => {
    try {
      const [i, s] = await Promise.all([fetch("/api/ticket-integrations"), fetch("/api/alert-sources")]);
      if (i.ok) setIntegrations(((await i.json()) as { integrations: Integration[] }).integrations);
      if (s.ok) setSources(((await s.json()) as { sources: Source[] }).sources);
    } catch { setMessage("Could not load integrations."); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<{ ok: boolean; data: Record<string, unknown> | null }>, success: string) {
    setMessage("");
    const r = await action();
    setMessage(r.ok ? success : String(r.data?.error ?? "Request failed."));
    if (r.ok) await load();
    return r;
  }

  async function addIntegration() {
    const r = await run(() => call("POST", "/api/ticket-integrations", { kind: tKind, name: tName, minSeverity: tSeverity, config: tConfig, credentials: tCred }), "Ticketing integration added.");
    if (r.ok) { setTName(""); setTConfig({}); setTCred({}); }
  }
  async function testIntegration(id: string) {
    setMessage("Testing connection…");
    const r = await call("POST", `/api/ticket-integrations/${id}/test`);
    setMessage(r.ok ? String(r.data?.message ?? "Connected.") : `Test failed: ${String(r.data?.message ?? r.data?.error ?? "unknown error")}`);
  }
  async function addSource() {
    const r = await run(() => call("POST", "/api/alert-sources", { kind: sKind, name: sName, defaultSeverity: sSeverity, snsTopicArn: sTopic || undefined }), "Alert source added. Copy its URL now: it is shown only once.");
    if (r.ok) { setRevealed({ name: sName, url: absolute(String(r.data?.url ?? "")) }); setSName(""); setSTopic(""); }
  }
  async function rotate(s: Source) {
    if (!window.confirm(`Issue a new URL for "${s.name}"? The current URL stops working immediately.`)) return;
    const r = await run(() => call("PATCH", `/api/alert-sources/${s.id}`, { rotateToken: true }), "New URL issued. Copy it now: it is shown only once.");
    if (r.ok) setRevealed({ name: s.name, url: absolute(String(r.data?.url ?? "")) });
  }
  const absolute = (u: string) => (u.startsWith("/") ? `${window.location.origin}${u}` : u);

  const spec = TICKET_FIELDS[tKind];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 16 }}>
      <div role="status" style={{ color: "var(--text-secondary)", fontSize: 12 }}>{message}</div>

      <Card>
        <CardHeader><h2>Ticketing: Jira, GitHub Issues, Linear, ServiceNow</h2></CardHeader>
        <CardContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ color: "var(--text-faint)", fontSize: 12.5, margin: 0 }}>
            A ticket is created when an incident opens (only incidents at or above the chosen severity, and only incidents opened after the integration was added) and is commented and closed when the incident resolves. Credentials are stored encrypted and never shown again.
          </p>
          {integrations.length === 0 && <p style={{ fontSize: 12.5, margin: 0 }}>No ticketing integrations yet.</p>}
          {integrations.map((i) => (
            <div key={i.id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
              <strong style={{ minWidth: 150 }}>{i.name}</strong>
              <span>{TICKET_LABEL[i.kind]}</span>
              <span className="mono" style={{ color: "var(--text-faint)" }}>{i.config.projectKey ?? i.config.repo ?? i.config.teamId ?? i.config.instanceUrl ?? ""}</span>
              <span style={{ color: "var(--text-faint)" }}>{i.minSeverity}+ · {i.ticketCount} ticket(s)</span>
              {i.lastError && <span role="alert" style={{ color: "var(--danger, #c23b3b)" }} title={i.lastError}>Last error: {i.lastError.slice(0, 80)}</span>}
              <ToggleSwitch checked={i.enabled} label={`Enable ${i.name}`} onChange={(next) => void run(() => call("PATCH", `/api/ticket-integrations/${i.id}`, { enabled: next }), next ? "Integration enabled." : "Integration disabled.")} />
              <Button type="button" variant="secondary" size="sm" onClick={() => void testIntegration(i.id)}>Test connection</Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => { if (window.confirm(`Delete "${i.name}"? Existing tickets are left untouched in ${TICKET_LABEL[i.kind]}.`)) void run(() => call("DELETE", `/api/ticket-integrations/${i.id}`), "Integration deleted."); }}>Delete</Button>
            </div>
          ))}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            <div className="field"><Label>Type</Label>
              <NativeSelect value={tKind} onChange={(e) => { setTKind(e.target.value as TicketKind); setTConfig({}); setTCred({}); }}>
                {TICKET_KINDS.map((k) => <NativeSelectOption key={k} value={k}>{TICKET_LABEL[k]}</NativeSelectOption>)}
              </NativeSelect></div>
            <div className="field"><Label>Name</Label><Input value={tName} onChange={(e) => setTName(e.target.value)} placeholder="e.g. Ops Jira" /></div>
            {spec.config.map((f) => (
              <div className="field" key={f.key} style={{ minWidth: 200 }}><Label>{f.label}{f.optional ? " (optional)" : ""}</Label>
                <Input value={tConfig[f.key] ?? ""} onChange={(e) => setTConfig({ ...tConfig, [f.key]: e.target.value })} placeholder={f.placeholder} /></div>
            ))}
            {spec.credentials.map((f) => (
              <div className="field" key={f.key} style={{ minWidth: 200 }}><Label>{f.label}</Label>
                <Input type="password" autoComplete="off" value={tCred[f.key] ?? ""} onChange={(e) => setTCred({ ...tCred, [f.key]: e.target.value })} /></div>
            ))}
            <div className="field"><Label>Create tickets for</Label>
              <NativeSelect value={tSeverity} onChange={(e) => setTSeverity(e.target.value)}>
                {TICKET_SEVERITIES.map((s) => <NativeSelectOption key={s} value={s}>{s} and above</NativeSelectOption>)}
              </NativeSelect></div>
            <Button type="button" variant="primary" size="sm" onClick={() => void addIntegration()}>Add integration</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><h2>Inbound alerts: Alertmanager, Grafana, generic JSON, AWS SNS</h2></CardHeader>
        <CardContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ color: "var(--text-faint)", fontSize: 12.5, margin: 0 }}>
            Each source has its own secret URL. Firing alerts open an incident (deduplicated per alert); a resolved alert closes it. Copy-paste configs: docs/INTEGRATIONS.md.
          </p>
          {revealed && (
            <div role="alert" style={{ fontSize: 12.5, padding: 10, border: "1px solid var(--border)", borderRadius: 8 }}>
              <strong>{revealed.name}</strong> webhook URL (shown once): <code className="mono" style={{ wordBreak: "break-all" }}>{revealed.url}</code>{" "}
              <Button type="button" variant="secondary" size="sm" onClick={() => { void navigator.clipboard.writeText(revealed.url).then(() => setMessage("URL copied."), () => setMessage("Copy failed: select the URL and copy it manually.")); }}>Copy</Button>{" "}
              <Button type="button" variant="secondary" size="sm" onClick={() => setRevealed(null)}>Done</Button>
            </div>
          )}
          {sources.length === 0 && <p style={{ fontSize: 12.5, margin: 0 }}>No alert sources yet.</p>}
          {sources.map((s) => (
            <div key={s.id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
              <strong style={{ minWidth: 150 }}>{s.name}</strong>
              <span>{SOURCE_KIND_LABEL[s.kind]}</span>
              <span className="mono" style={{ color: "var(--text-faint)" }}>…/{s.tokenPrefix}…</span>
              <span style={{ color: "var(--text-faint)" }}>default {s.defaultSeverity} · {s.openIncidents} open · {s.lastReceivedAt ? `last received ${new Date(s.lastReceivedAt).toLocaleString()}` : "nothing received yet"}</span>
              {s.lastError && <span role="alert" style={{ color: "var(--danger, #c23b3b)" }} title={s.lastError}>{s.lastError.slice(0, 80)}</span>}
              <ToggleSwitch checked={s.enabled} label={`Enable ${s.name}`} onChange={(next) => void run(() => call("PATCH", `/api/alert-sources/${s.id}`, { enabled: next }), next ? "Source enabled." : "Source disabled.")} />
              <Button type="button" variant="secondary" size="sm" onClick={() => void rotate(s)}>New URL</Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => { if (window.confirm(`Delete "${s.name}"? Its URL stops working and its open alerts are closed.`)) void run(() => call("DELETE", `/api/alert-sources/${s.id}`), "Source deleted."); }}>Delete</Button>
            </div>
          ))}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            <div className="field"><Label>Type</Label>
              <NativeSelect value={sKind} onChange={(e) => setSKind(e.target.value as SourceKind)}>
                {SOURCE_KINDS.map((k) => <NativeSelectOption key={k} value={k}>{SOURCE_KIND_LABEL[k]}</NativeSelectOption>)}
              </NativeSelect></div>
            <div className="field"><Label>Name</Label><Input value={sName} onChange={(e) => setSName(e.target.value)} placeholder="e.g. Prometheus prod" /></div>
            <div className="field"><Label>Severity when the alert has none</Label>
              <NativeSelect value={sSeverity} onChange={(e) => setSSeverity(e.target.value)}>
                {TICKET_SEVERITIES.map((s) => <NativeSelectOption key={s} value={s}>{s}</NativeSelectOption>)}
              </NativeSelect></div>
            {sKind === "aws_sns" && <div className="field" style={{ minWidth: 280 }}><Label>Only accept topic ARN (optional)</Label><Input value={sTopic} onChange={(e) => setSTopic(e.target.value)} placeholder="arn:aws:sns:us-east-1:123456789012:alarms" /></div>}
            <Button type="button" variant="primary" size="sm" onClick={() => void addSource()}>Add source</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
