"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Panel, StatusBadge } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { api } from "@/lib/api-client";
import { fmtDateTime } from "@/lib/ui-format";

type Condition =
  | { kind: "threshold"; op: ">" | ">=" | "<" | "<=" | "="; value: number }
  | { kind: "no_data"; minutes: number }
  | { kind: "change"; pct: number; direction: "increase" | "decrease" | "any"; windowMinutes: number };
type Rule = {
  id: string; name: string; enabled: boolean; metric: string; scopeKind: "all" | "tag" | "server"; scopeTag: string | null; scopeServerId: string | null; scopeServerName: string | null;
  condition: Condition; durationMinutes: number; severity: "info" | "warning" | "critical"; summary: string; firingCount: number; targetCount: number;
};
type Preview = { targets: number; truncated: boolean; servers: Array<{ serverId: string; serverName: string; samples: number; windows: Array<{ start: string; end: string; peak: number | null; ongoing: boolean; minutes: number }> }> };
type Form = {
  name: string; metric: string; customName: string; scopeKind: "all" | "tag" | "server"; tag: string; serverId: string;
  kind: Condition["kind"]; op: ">" | ">=" | "<" | "<=" | "="; value: string; durationMinutes: string; noDataMinutes: string; pct: string; direction: "increase" | "decrease" | "any"; windowMinutes: string;
  severity: "info" | "warning" | "critical"; enabled: boolean;
};
const EMPTY: Form = { name: "", metric: "cpu", customName: "", scopeKind: "all", tag: "", serverId: "", kind: "threshold", op: ">", value: "90", durationMinutes: "5", noDataMinutes: "5", pct: "50", direction: "increase", windowMinutes: "15", severity: "warning", enabled: true };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" });
  const payload = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(payload?.error ?? `Request failed (${response.status}).`);
  return payload as T;
}

function toBody(f: Form) {
  const metric = f.metric === "custom" ? `custom:${f.customName.trim()}` : f.metric;
  const condition = f.kind === "threshold" ? { kind: "threshold", op: f.op, value: Number(f.value) }
    : f.kind === "no_data" ? { kind: "no_data", minutes: Number(f.noDataMinutes) }
    : { kind: "change", pct: Number(f.pct), direction: f.direction, windowMinutes: Number(f.windowMinutes) };
  const scope = f.scopeKind === "tag" ? { kind: "tag", tag: f.tag } : f.scopeKind === "server" ? { kind: "server", serverId: f.serverId } : { kind: "all" };
  return { name: f.name, enabled: f.enabled, metric, scope, condition, durationMinutes: f.kind === "threshold" ? Number(f.durationMinutes) : 0, severity: f.severity };
}

function toForm(r: Rule): Form {
  const builtin = ["cpu", "memory", "disk"].includes(r.metric);
  const c = r.condition;
  return {
    ...EMPTY, name: r.name, enabled: r.enabled, metric: builtin ? r.metric : "custom", customName: builtin ? "" : r.metric.replace(/^custom:/, ""),
    scopeKind: r.scopeKind, tag: r.scopeTag ?? "", serverId: r.scopeServerId ?? "", severity: r.severity, kind: c.kind, durationMinutes: String(r.durationMinutes),
    ...(c.kind === "threshold" ? { op: c.op, value: String(c.value) } : {}),
    ...(c.kind === "no_data" ? { noDataMinutes: String(c.minutes) } : {}),
    ...(c.kind === "change" ? { pct: String(c.pct), direction: c.direction, windowMinutes: String(c.windowMinutes) } : {}),
  };
}

export function AlertRulesPanel() {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [servers, setServers] = useState<Array<{ id: string; name: string }>>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<"save" | "preview" | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);

  const load = useCallback(async () => {
    try {
      const [r, s] = await Promise.all([call<{ rules: Rule[] }>("GET", "/alert-rules"), api.servers()]);
      setRules(r.rules); setServers(s.map((x) => ({ id: x.id, name: x.name }))); setLoadError(null);
    } catch (e) { setLoadError(e instanceof Error ? e.message : "Could not load alert rules."); }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 30_000); return () => clearInterval(t); }, [load]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => { setForm((f) => ({ ...f, [key]: value })); setPreview(null); };

  async function save(e: FormEvent) {
    e.preventDefault(); setBusy("save"); setNotice(null);
    try {
      await call(editing ? "PUT" : "POST", editing ? `/alert-rules/${editing}` : "/alert-rules", toBody(form));
      setNotice({ tone: "good", text: editing ? "Rule updated." : "Rule created. The worker picks it up within 30 seconds." });
      setForm(EMPTY); setEditing(null); setPreview(null); await load();
    } catch (err) { setNotice({ tone: "critical", text: err instanceof Error ? err.message : "Could not save the rule." }); }
    finally { setBusy(null); }
  }

  async function runPreview() {
    setBusy("preview"); setNotice(null);
    try { setPreview(await call<Preview>("POST", "/alert-rules/preview", toBody(form))); }
    catch (err) { setPreview(null); setNotice({ tone: "critical", text: err instanceof Error ? err.message : "Preview failed." }); }
    finally { setBusy(null); }
  }

  async function toggle(rule: Rule) {
    setNotice(null);
    try {
      const body = { ...toBody(toForm(rule)), enabled: !rule.enabled };
      await call("PUT", `/alert-rules/${rule.id}`, body); await load();
    } catch (err) { setNotice({ tone: "critical", text: err instanceof Error ? err.message : "Could not update the rule." }); }
  }

  async function remove(rule: Rule) {
    try { await call("DELETE", `/alert-rules/${rule.id}`); setNotice({ tone: "good", text: `Deleted “${rule.name}”.` }); await load(); }
    catch (err) { setNotice({ tone: "critical", text: err instanceof Error ? err.message : "Could not delete the rule." }); }
  }

  const sevStatus = (s: Rule["severity"]) => (s === "critical" ? "critical" : s === "warning" ? "warning" : "info") as "critical" | "warning" | "info";

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {notice && <div role="status" className={`notice ${notice.tone}`}>{notice.text}</div>}
      <Panel title={editing ? "Edit rule" : "New rule"}>
        <form onSubmit={save} style={{ display: "grid", gap: 12 }}>
          <div className="form-grid-2">
            <div className="field"><Label htmlFor="ar-name">Name</Label><Input id="ar-name" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="High CPU on production" maxLength={120} required /></div>
            <div className="field"><Label htmlFor="ar-sev">Severity</Label>
              <NativeSelect id="ar-sev" value={form.severity} onChange={(e) => set("severity", e.target.value as Form["severity"])}>
                <option value="info">Info</option><option value="warning">Warning</option><option value="critical">Critical</option>
              </NativeSelect></div>
          </div>
          <div className="form-grid-2">
            <div className="field"><Label htmlFor="ar-metric">Metric</Label>
              <NativeSelect id="ar-metric" value={form.metric} onChange={(e) => set("metric", e.target.value)}>
                <option value="cpu">CPU %</option><option value="memory">Memory %</option><option value="disk">Disk %</option><option value="custom">Custom metric…</option>
              </NativeSelect></div>
            {form.metric === "custom" && <div className="field"><Label htmlFor="ar-custom">Custom metric name</Label><Input id="ar-custom" className="mono" value={form.customName} onChange={(e) => set("customName", e.target.value)} placeholder="queue.depth" required /></div>}
          </div>
          <div className="form-grid-2">
            <div className="field"><Label htmlFor="ar-scope">Applies to</Label>
              <NativeSelect id="ar-scope" value={form.scopeKind} onChange={(e) => set("scopeKind", e.target.value as Form["scopeKind"])}>
                <option value="all">All servers</option><option value="tag">Servers with a tag</option><option value="server">One server</option>
              </NativeSelect></div>
            {form.scopeKind === "tag" && <div className="field"><Label htmlFor="ar-tag">Tag</Label><Input id="ar-tag" value={form.tag} onChange={(e) => set("tag", e.target.value)} placeholder="production" required /></div>}
            {form.scopeKind === "server" && <div className="field"><Label htmlFor="ar-server">Server</Label>
              <NativeSelect id="ar-server" value={form.serverId} onChange={(e) => set("serverId", e.target.value)} required>
                <option value="">Select a server…</option>{servers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </NativeSelect></div>}
          </div>
          <div className="field"><Label htmlFor="ar-kind">Condition</Label>
            <NativeSelect id="ar-kind" value={form.kind} onChange={(e) => set("kind", e.target.value as Form["kind"])}>
              <option value="threshold">Value compared with a threshold</option><option value="no_data">No data received</option><option value="change">Change vs the previous window</option>
            </NativeSelect></div>
          {form.kind === "threshold" && (
            <div className="form-grid-2">
              <div className="field"><Label htmlFor="ar-op">Value is</Label>
                <div style={{ display: "flex", gap: 8 }}>
                  <NativeSelect id="ar-op" value={form.op} onChange={(e) => set("op", e.target.value as Form["op"])} style={{ maxWidth: 90 }}>
                    {[">", ">=", "<", "<=", "="].map((o) => <option key={o} value={o}>{o}</option>)}
                  </NativeSelect>
                  <Input type="number" step="any" value={form.value} onChange={(e) => set("value", e.target.value)} aria-label="Threshold" required />
                </div></div>
              <div className="field"><Label htmlFor="ar-dur">For (minutes) <span className="hint">0 = fire immediately</span></Label><Input id="ar-dur" type="number" min={0} max={1440} value={form.durationMinutes} onChange={(e) => set("durationMinutes", e.target.value)} required /></div>
            </div>
          )}
          {form.kind === "no_data" && <div className="field"><Label htmlFor="ar-nd">No data for (minutes)</Label><Input id="ar-nd" type="number" min={1} max={1440} value={form.noDataMinutes} onChange={(e) => set("noDataMinutes", e.target.value)} required /></div>}
          {form.kind === "change" && (
            <div className="form-grid-2">
              <div className="field"><Label htmlFor="ar-dir">Direction</Label>
                <NativeSelect id="ar-dir" value={form.direction} onChange={(e) => set("direction", e.target.value as Form["direction"])}>
                  <option value="increase">Increases</option><option value="decrease">Decreases</option><option value="any">Changes either way</option>
                </NativeSelect></div>
              <div className="field"><Label htmlFor="ar-pct">By at least (%)</Label><Input id="ar-pct" type="number" min={1} step="any" value={form.pct} onChange={(e) => set("pct", e.target.value)} required /></div>
              <div className="field"><Label htmlFor="ar-win">Window (minutes) <span className="hint">current average vs the window before</span></Label><Input id="ar-win" type="number" min={1} max={720} value={form.windowMinutes} onChange={(e) => set("windowMinutes", e.target.value)} required /></div>
            </div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button type="submit" disabled={busy !== null}>{busy === "save" ? "Saving…" : editing ? "Save changes" : "Create rule"}</Button>
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void runPreview()}>{busy === "preview" ? "Replaying…" : "Preview last 24 hours"}</Button>
            {editing && <Button type="button" variant="ghost" onClick={() => { setEditing(null); setForm(EMPTY); setPreview(null); }}>Cancel edit</Button>}
          </div>
        </form>
        {preview && (
          <div style={{ marginTop: 16, display: "grid", gap: 8 }} aria-live="polite">
            <strong>{preview.servers.every((s) => s.windows.length === 0) ? "This rule would not have fired in the last 24 hours." : "This rule would have fired:"}</strong>
            {preview.targets === 0 && <p className="muted">No active servers match this scope.</p>}
            {preview.truncated && <p className="muted">Showing the first {preview.servers.length} of {preview.targets} matching servers.</p>}
            {preview.servers.map((s) => (
              <div key={s.serverId}>
                <div><strong>{s.serverName}</strong> <span className="muted">({s.samples} one-minute samples)</span></div>
                {s.samples === 0 ? <div className="muted">No data in the last 24 hours.</div> : s.windows.length === 0 ? <div className="muted">Would not have fired.</div> : (
                  <ul style={{ margin: "4px 0 0 18px" }}>
                    {s.windows.map((w) => <li key={w.start}>{fmtDateTime(w.start)} for {w.minutes} min{w.ongoing ? " (still firing)" : ""}{w.peak !== null ? `, peak ${w.peak}` : ""}</li>)}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Rules" count={rules?.length}>
        {loadError ? <div role="alert" className="notice critical">{loadError} <Button type="button" size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div>
          : rules === null ? <p className="muted">Loading…</p>
          : rules.length === 0 ? <p className="muted">No alert rules yet. Create one above.</p> : (
            <div style={{ overflowX: "auto" }}>
              <table className="table">
                <thead><tr><th>Name</th><th>Condition</th><th>Applies to</th><th>Severity</th><th>State</th><th /></tr></thead>
                <tbody>
                  {rules.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td className="mono">{r.summary}</td>
                      <td>{r.scopeKind === "all" ? "All servers" : r.scopeKind === "tag" ? `Tag: ${r.scopeTag}` : r.scopeServerName ?? "One server"} <span className="muted">({r.targetCount})</span></td>
                      <td><StatusBadge status={sevStatus(r.severity)} label={r.severity} /></td>
                      <td>{!r.enabled ? <StatusBadge status="unknown" label="Disabled" /> : r.firingCount > 0 ? <StatusBadge status="critical" label={`${r.firingCount} firing`} /> : <StatusBadge status="good" label="OK" />}</td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(r.id); setForm(toForm(r)); setPreview(null); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Edit</Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => void toggle(r)}>{r.enabled ? "Disable" : "Enable"}</Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setDeleting(r)}>Delete</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Panel>
      <ConfirmDialog open={deleting !== null} title="Delete alert rule" description={<>Delete <strong>{deleting?.name}</strong>? Its open incidents are resolved automatically.</>} confirmLabel="Delete"
        onConfirm={async () => { if (deleting) await remove(deleting); setDeleting(null); }} onClose={() => setDeleting(null)} />
    </div>
  );
}
