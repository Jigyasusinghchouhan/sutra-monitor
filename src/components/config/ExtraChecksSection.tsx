"use client";

import { FormEvent, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { StatusBadge } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useAutoRefresh } from "@/lib/useAutoRefresh";
import { EMPTY_EXTRA_FORM, EXTRA_CHECK_LABELS, EXTRA_CHECK_TYPES, ExtraCheckForm, ExtraCheckType, NETWORK_PRESETS, NETWORK_PRESET_INFO, NetworkPreset, buildExtraCheckBody, buildNetworkPresetBodies, heartbeatPingUrl } from "@/lib/extra-check-form";

type ExtraCheck = {
  id: string; name: string; checkType: string; config: Record<string, unknown>; enabled: boolean; intervalSec: number;
  failureThreshold: number; retryIntervalSec: number | null; confirmations: number; flapCooldownMinutes: number | null;
  latestStatus?: "ok" | "fail" | "unknown"; latestDetail?: Record<string, unknown>; lastObservedAt?: string; lastPingAt?: string | null;
};

const SHOWN = new Set<string>(["domain", "dns", "tcp", "heartbeat", "ping", "snmp"]); // ssl checks already appear in the websites list above

function target(check: ExtraCheck): string {
  const c = check.config;
  if (check.checkType === "domain") return String(c.domain ?? "");
  if (check.checkType === "heartbeat") return `every ${Math.round(check.intervalSec / 60)} min + ${String(c.graceSec ?? 60)}s grace`;
  if (check.checkType === "snmp") return `${String(c.hostname ?? "")} OID ${String(c.oid ?? "")}`;
  return `${String(c.hostname ?? "")}${c.port ? `:${String(c.port)}` : ""}${check.checkType === "dns" ? ` (${String(c.recordType ?? "A")})` : ""}`;
}

function summary(check: ExtraCheck): string {
  const d = check.latestDetail ?? {};
  if (typeof d.error === "string") return d.error;
  if (check.checkType === "domain" && typeof d.daysRemaining === "number") return `Expires in ${d.daysRemaining} day(s)`;
  if (check.checkType === "dns" && Array.isArray(d.records)) return (d.records as string[]).slice(0, 3).join(", ");
  if (check.checkType === "heartbeat" && check.lastPingAt) return `Last check-in ${new Date(check.lastPingAt).toLocaleString()}`;
  if (typeof d.reason === "string") return d.reason;
  return "";
}

/** One-click check bundles (ping + SNMP) for a network device. Each button POSTs the checks through the normal /api/checks flow. */
export function NetworkPresets({ hostname: initialHost = "", onCreated }: { hostname?: string; onCreated?: () => void }) {
  const [hostname, setHostname] = useState(initialHost);
  const [community, setCommunity] = useState("public");
  const [busy, setBusy] = useState<NetworkPreset | null>(null);
  const [result, setResult] = useState<{ tone: "good" | "critical"; text: string } | null>(null);

  async function apply(preset: NetworkPreset) {
    setResult(null);
    const built = buildNetworkPresetBodies(preset, hostname, community);
    if (!built.bodies) { setResult({ tone: "critical", text: built.error ?? "Invalid preset." }); return; }
    setBusy(preset);
    let created = 0;
    try {
      for (const body of built.bodies) {
        const response = await fetch("/api/checks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        if (!response.ok) throw new Error(`${String(body.name)}: ${payload?.error ?? "could not be created."}`);
        created += 1;
      }
      setResult({ tone: "good", text: `Created ${created} checks for ${hostname.trim()}.` });
      onCreated?.();
    } catch (e) {
      setResult({ tone: "critical", text: `${created > 0 ? `Created ${created} of ${built.bodies.length} checks. ` : ""}${e instanceof Error ? e.message : "Could not create the checks."}` });
      if (created > 0) onCreated?.();
    } finally { setBusy(null); }
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div className="form-grid-2">
        <div className="field"><Label htmlFor="np-host">Device hostname or IP</Label><Input id="np-host" className="mono" value={hostname} onChange={(e) => setHostname(e.target.value)} placeholder="192.168.1.1" /></div>
        <div className="field"><Label htmlFor="np-comm">SNMP community <span className="hint">(v2c, read-only)</span></Label><Input id="np-comm" autoComplete="off" value={community} onChange={(e) => setCommunity(e.target.value)} /></div>
      </div>
      <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))" }}>
        {NETWORK_PRESETS.map((p) => (
          <Button key={p} type="button" variant="secondary" disabled={busy !== null} onClick={() => void apply(p)} title={NETWORK_PRESET_INFO[p].detail} style={{ height: "auto", whiteSpace: "normal", textAlign: "left", justifyContent: "flex-start", padding: "8px 12px" }}>
            {busy === p ? "Creating…" : NETWORK_PRESET_INFO[p].label}
          </Button>
        ))}
      </div>
      <div role="status" aria-live="polite">
        {result && <p style={{ margin: 0, fontSize: 12.5, color: result.tone === "good" ? "var(--text-primary)" : "var(--critical-text)" }}>{result.tone === "good" ? "✓ " : "✕ Failed. "}{result.text}</p>}
      </div>
    </div>
  );
}

export default function ExtraChecksSection() {
  const [checks, setChecks] = useState<ExtraCheck[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<ExtraCheckForm>(EMPTY_EXTRA_FORM);
  const [error, setError] = useState("");
  const [token, setToken] = useState<{ name: string; url: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ExtraCheck | null>(null);
  const set = <K extends keyof ExtraCheckForm>(key: K, value: ExtraCheckForm[K]) => setForm((f) => ({ ...f, [key]: value }));

  const fetchData = useCallback(async () => {
    const response = await fetch("/api/checks");
    if (!response.ok) throw new Error("Unable to load checks.");
    const payload = await response.json() as { checks?: ExtraCheck[] };
    setChecks((payload.checks ?? []).filter((c) => SHOWN.has(c.checkType)));
  }, []);
  useAutoRefresh(fetchData);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const built = buildExtraCheckBody(form);
    if (!built.body) { setError(built.error ?? "Invalid form."); return; }
    const response = await fetch("/api/checks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(built.body) });
    const payload = await response.json().catch(() => null) as { check?: ExtraCheck; heartbeatToken?: string; error?: string } | null;
    if (!response.ok || !payload?.check) { setError(payload?.error ?? "Could not create the check."); return; }
    if (payload.heartbeatToken) setToken({ name: payload.check.name, url: heartbeatPingUrl(window.location.origin, payload.heartbeatToken) });
    setForm(EMPTY_EXTRA_FORM); setShowForm(false);
    await fetchData().catch(() => undefined);
  }

  async function rotate(check: ExtraCheck) {
    const response = await fetch(`/api/checks/${check.id}/heartbeat-token`, { method: "POST" });
    const payload = await response.json().catch(() => null) as { heartbeatToken?: string; error?: string } | null;
    if (!response.ok || !payload?.heartbeatToken) { setError(payload?.error ?? "Could not rotate the token."); return; }
    setToken({ name: check.name, url: heartbeatPingUrl(window.location.origin, payload.heartbeatToken) });
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const response = await fetch(`/api/checks/${deleteTarget.id}`, { method: "DELETE" });
    if (!response.ok) { const body = await response.json().catch(() => null); setError(body?.error ?? "Could not remove the check."); }
    setDeleteTarget(null);
    await fetchData().catch(() => undefined);
  }

  const isDaysType = form.type === "ssl" || form.type === "domain";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>Domain, DNS, port and cron checks</h2>
        <Button variant="primary" size="sm" onClick={() => setShowForm((v) => !v)}>{showForm ? "Cancel" : "Add check"}</Button>
      </div>

      {token && (
        <Card style={{ padding: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>Ping URL for &quot;{token.name}&quot; (shown once, copy it now)</p>
          <code style={{ display: "block", wordBreak: "break-all", margin: "6px 0" }}>{token.url}</code>
          <p style={{ margin: 0, fontSize: 12 }}>Call it from the end of your job, e.g. <code>curl -fsS -m 10 --retry 3 {token.url}</code></p>
          <Button variant="ghost" size="sm" onClick={() => setToken(null)}>Dismiss</Button>
        </Card>
      )}
      {error && !showForm && <p style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{error}</p>}

      <Card style={{ padding: 12, display: "grid", gap: 8 }}>
        <p style={{ margin: 0, fontWeight: 600 }}>Network device presets</p>
        <p style={{ margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>Router, switch, firewall, printer or UPS without an agent: one click creates a ping check and an SNMP check.</p>
        <NetworkPresets onCreated={() => void fetchData().catch(() => undefined)} />
      </Card>

      {showForm && (
        <Card style={{ padding: 12 }}>
          <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="form-grid-2">
              <div className="field"><Label>Type</Label>
                <NativeSelect value={form.type} onChange={(e) => set("type", e.target.value as ExtraCheckType)}>
                  {EXTRA_CHECK_TYPES.map((t) => <option key={t} value={t}>{EXTRA_CHECK_LABELS[t]}</option>)}
                </NativeSelect></div>
              <div className="field"><Label>Name</Label><Input value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={120} /></div>
            </div>
            {form.type === "domain" && <div className="field"><Label>Domain</Label><Input placeholder="example.com" value={form.domain} onChange={(e) => set("domain", e.target.value)} /></div>}
            {(form.type === "ssl" || form.type === "dns" || form.type === "tcp" || form.type === "ping" || form.type === "snmp") && (
              <div className="form-grid-2">
                <div className="field"><Label>Hostname</Label><Input placeholder="example.com" value={form.hostname} onChange={(e) => set("hostname", e.target.value)} /></div>
                {form.type !== "dns" && form.type !== "ping" && <div className="field"><Label>Port {form.type === "ssl" && <span className="hint">(default 443)</span>}{form.type === "snmp" && <span className="hint">(default 161)</span>}</Label><Input inputMode="numeric" value={form.port} onChange={(e) => set("port", e.target.value)} /></div>}
              </div>
            )}
            {form.type === "snmp" && (
              <>
                <div className="form-grid-2">
                  <div className="field"><Label>SNMP community <span className="hint">(read-only, default public; stored encrypted)</span></Label><Input type="password" autoComplete="off" value={form.community} onChange={(e) => set("community", e.target.value)} /></div>
                  <div className="field"><Label>OID <span className="hint">(default sysUpTime 1.3.6.1.2.1.1.3.0)</span></Label><Input value={form.oid} onChange={(e) => set("oid", e.target.value)} /></div>
                </div>
                <div className="form-grid-2">
                  <div className="field"><Label>Alert if value below <span className="hint">(optional)</span></Label><Input inputMode="decimal" value={form.snmpMin} onChange={(e) => set("snmpMin", e.target.value)} /></div>
                  <div className="field"><Label>Alert if value above <span className="hint">(optional)</span></Label><Input inputMode="decimal" value={form.snmpMax} onChange={(e) => set("snmpMax", e.target.value)} /></div>
                </div>
              </>
            )}
            {form.type === "dns" && (
              <div className="form-grid-2">
                <div className="field"><Label>Record type</Label>
                  <NativeSelect value={form.recordType} onChange={(e) => set("recordType", e.target.value)}>
                    {["A", "AAAA", "CNAME", "MX", "NS", "TXT"].map((t) => <option key={t} value={t}>{t}</option>)}
                  </NativeSelect></div>
                <div className="field"><Label>Expected value <span className="hint">(optional)</span></Label><Input value={form.expected} onChange={(e) => set("expected", e.target.value)} /></div>
              </div>
            )}
            {isDaysType && <div className="field"><Label>Alert when fewer than N days remain <span className="hint">(default {form.type === "ssl" ? 14 : 30})</span></Label><Input inputMode="numeric" value={form.warnDays} onChange={(e) => set("warnDays", e.target.value)} /></div>}
            {form.type === "heartbeat" && (
              <div className="form-grid-2">
                <div className="field"><Label>Expected check-in every (minutes)</Label><Input inputMode="decimal" value={form.periodMin} onChange={(e) => set("periodMin", e.target.value)} /></div>
                <div className="field"><Label>Grace period (seconds)</Label><Input inputMode="numeric" value={form.graceSec} onChange={(e) => set("graceSec", e.target.value)} /></div>
              </div>
            )}
            <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>Reduce false alerts</p>
            <div className="form-grid-2">
              <div className="field"><Label>Failures before alerting</Label><Input inputMode="numeric" value={form.failureThreshold} onChange={(e) => set("failureThreshold", e.target.value)} /></div>
              {form.type !== "heartbeat" && form.type !== "domain" && <>
                <div className="field"><Label>Retry interval (s) <span className="hint">while failing, before alerting</span></Label><Input inputMode="numeric" value={form.retryIntervalSec} onChange={(e) => set("retryIntervalSec", e.target.value)} /></div>
                <div className="field"><Label>Confirmation re-probes (0-3)</Label><Input inputMode="numeric" value={form.confirmations} onChange={(e) => set("confirmations", e.target.value)} /></div>
              </>}
              <div className="field"><Label>Flap cooldown (min) <span className="hint">empty = global</span></Label><Input inputMode="numeric" value={form.flapCooldownMinutes} onChange={(e) => set("flapCooldownMinutes", e.target.value)} /></div>
            </div>
            {error && <p style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{error}</p>}
            <div><Button variant="primary" type="submit">Create check</Button></div>
          </form>
        </Card>
      )}

      {checks.length === 0 ? (
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>No domain, DNS, TCP, ping, SNMP or cron checks yet. Use a preset above or choose Add check.</p>
      ) : checks.map((check) => (
        <Card key={check.id} style={{ padding: 12, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <strong>{check.name}</strong>
              <StatusBadge status={check.latestStatus === "ok" ? "good" : check.latestStatus === "fail" ? "critical" : "unknown"} label={check.latestStatus === "ok" ? "OK" : check.latestStatus === "fail" ? "Failing" : "Waiting"} />
            </div>
            <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{EXTRA_CHECK_LABELS[check.checkType as ExtraCheckType] ?? check.checkType} · {target(check)}</div>
            {summary(check) && <div style={{ fontSize: 12 }}>{summary(check)}</div>}
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            {check.checkType === "heartbeat" && <Button variant="ghost" size="sm" onClick={() => rotate(check)}>New ping URL</Button>}
            <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(check)}>Remove</Button>
          </div>
        </Card>
      ))}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Remove check"
        description={<>Remove <strong>{deleteTarget?.name}</strong>? This stops monitoring it and archives its history.</>}
        confirmLabel="Remove check"
        confirmVariant="danger"
        onConfirm={confirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
