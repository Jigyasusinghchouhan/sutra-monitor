"use client";

import { FormEvent, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { StatusBadge } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useAutoRefresh } from "@/lib/useAutoRefresh";
import { ApiFlowSteps } from "@/components/config/ApiFlowSteps";
import {
  ASSERTION_LABELS, EMPTY_API_FLOW_FORM, buildApiFlowBody, buildStepsConfig, configToForm, emptyAssertion, emptyExtraction, emptyStep,
  type ApiFlowForm, type FormAssertion, type FormExtraction, type FormHeader, type FormStep,
} from "@/lib/api-flow-form";

type FlowCheck = {
  id: string; name: string; checkType: string; config: Record<string, unknown>; enabled: boolean; intervalSec: number; failureThreshold: number;
  latestStatus?: "ok" | "fail" | "unknown"; latestDetail?: Record<string, unknown>; latencyMs?: number | null;
};

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];
const ASSERTION_TYPES = Object.keys(ASSERTION_LABELS) as FormAssertion["type"][];

function update<T>(list: T[], index: number, patch: Partial<T>): T[] { return list.map((x, i) => (i === index ? { ...x, ...patch } : x)); }

function StepEditor({ step, index, count, onChange, onRemove, onMove }: { step: FormStep; index: number; count: number; onChange: (s: FormStep) => void; onRemove: () => void; onMove: (dir: -1 | 1) => void }) {
  const set = (patch: Partial<FormStep>) => onChange({ ...step, ...patch });
  return (
    <Card style={{ padding: 12, display: "grid", gap: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <strong style={{ fontSize: 13 }}>Step {index + 1}</strong>
        <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
          <Button type="button" variant="ghost" size="sm" disabled={index === 0} onClick={() => onMove(-1)}>Up</Button>
          <Button type="button" variant="ghost" size="sm" disabled={index === count - 1} onClick={() => onMove(1)}>Down</Button>
          <Button type="button" variant="ghost" size="sm" disabled={count === 1} onClick={onRemove}>Remove</Button>
        </span>
      </div>
      <div className="form-grid-2">
        <div className="field"><Label>Step name</Label><Input value={step.name} maxLength={80} placeholder="Log in" onChange={(e) => set({ name: e.target.value })} /></div>
        <div className="field"><Label>Timeout (ms)</Label><Input inputMode="numeric" value={step.timeoutMs} onChange={(e) => set({ timeoutMs: e.target.value })} /></div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: 8 }}>
        <div className="field"><Label>Method</Label><NativeSelect value={step.method} onChange={(e) => set({ method: e.target.value })}>{METHODS.map((m) => <option key={m}>{m}</option>)}</NativeSelect></div>
        <div className="field"><Label>URL <span className="hint">(use {"{{var}}"} for extracted values)</span></Label><Input value={step.url} placeholder="https://api.example.com/login" onChange={(e) => set({ url: e.target.value })} /></div>
      </div>

      <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>Headers</p>
      {step.headers.map((h, hi) => (
        <div key={hi} style={{ display: "grid", gridTemplateColumns: "1fr 1.5fr auto auto", gap: 6, alignItems: "center" }}>
          <Input aria-label="Header name" placeholder="Authorization" value={h.name} onChange={(e) => set({ headers: update<FormHeader>(step.headers, hi, { name: e.target.value }) })} />
          <Input aria-label="Header value" type={h.secret ? "password" : "text"} autoComplete="off" placeholder={h.secret && h.hasValue ? "stored (leave blank to keep)" : "value"} value={h.value} onChange={(e) => set({ headers: update<FormHeader>(step.headers, hi, { value: e.target.value }) })} />
          <label style={{ fontSize: 12, display: "flex", gap: 4, alignItems: "center" }}><input type="checkbox" checked={h.secret} onChange={(e) => set({ headers: update<FormHeader>(step.headers, hi, { secret: e.target.checked }) })} />secret</label>
          <Button type="button" variant="ghost" size="sm" onClick={() => set({ headers: step.headers.filter((_, i) => i !== hi) })}>Remove</Button>
        </div>
      ))}
      <div><Button type="button" variant="secondary" size="sm" onClick={() => set({ headers: [...step.headers, { name: "", value: "", secret: false, hasValue: false }] })}>Add header</Button></div>

      {step.method !== "GET" && step.method !== "HEAD" && (
        <div className="field"><Label>Body</Label><Textarea className="mono" rows={3} value={step.body} maxLength={10000} onChange={(e) => set({ body: e.target.value })} /></div>
      )}

      <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>Assertions <span className="hint">(no status assertion = any status below 400 passes)</span></p>
      {step.assertions.map((a, ai) => {
        const setA = (patch: Partial<FormAssertion>) => set({ assertions: update<FormAssertion>(step.assertions, ai, patch) });
        return (
          <div key={ai} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <NativeSelect aria-label="Assertion type" value={a.type} onChange={(e) => set({ assertions: update<FormAssertion>(step.assertions, ai, emptyAssertion(e.target.value as FormAssertion["type"])) })}>
              {ASSERTION_TYPES.map((t) => <option key={t} value={t}>{ASSERTION_LABELS[t]}</option>)}
            </NativeSelect>
            {a.type === "status" && <Input aria-label="Status codes" style={{ width: 140 }} placeholder="200-299,301" value={a.value} onChange={(e) => setA({ value: e.target.value })} />}
            {a.type === "response_time" && <Input aria-label="Max ms" style={{ width: 100 }} inputMode="numeric" value={a.maxMs} onChange={(e) => setA({ maxMs: e.target.value })} />}
            {a.type === "header" && <><Input aria-label="Header" style={{ width: 160 }} placeholder="Content-Type" value={a.name} onChange={(e) => setA({ name: e.target.value })} /><Input aria-label="Contains (optional)" style={{ width: 180 }} placeholder="contains (optional)" value={a.value} onChange={(e) => setA({ value: e.target.value })} /></>}
            {a.type === "body_regex" && <Input aria-label="Regex" className="mono" style={{ width: 260 }} placeholder={'"status":\\s*"ok"'} value={a.pattern} onChange={(e) => setA({ pattern: e.target.value })} />}
            {a.type === "json_path" && <>
              <Input aria-label="JSON path" className="mono" style={{ width: 180 }} placeholder="data.items[0].id" value={a.path} onChange={(e) => setA({ path: e.target.value })} />
              <NativeSelect aria-label="Operator" value={a.op} onChange={(e) => setA({ op: e.target.value as FormAssertion["op"] })}>
                <option value="equals">equals</option><option value="contains">contains</option><option value="exists">exists</option><option value="not_exists">does not exist</option>
              </NativeSelect>
              {(a.op === "equals" || a.op === "contains") && <Input aria-label="Expected" style={{ width: 180 }} placeholder="expected value" value={a.value} onChange={(e) => setA({ value: e.target.value })} />}
            </>}
            <Button type="button" variant="ghost" size="sm" onClick={() => set({ assertions: step.assertions.filter((_, i) => i !== ai) })}>Remove</Button>
          </div>
        );
      })}
      <div><Button type="button" variant="secondary" size="sm" onClick={() => set({ assertions: [...step.assertions, emptyAssertion("json_path")] })}>Add assertion</Button></div>

      <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>Extract variables for later steps</p>
      {step.extractions.map((x, xi) => {
        const setX = (patch: Partial<FormExtraction>) => set({ extractions: update<FormExtraction>(step.extractions, xi, patch) });
        return (
          <div key={xi} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <Input aria-label="Variable name" style={{ width: 140 }} placeholder="token" value={x.name} onChange={(e) => setX({ name: e.target.value })} />
            <NativeSelect aria-label="Source" value={x.source} onChange={(e) => setX({ source: e.target.value as FormExtraction["source"] })}><option value="json_path">from JSON path</option><option value="regex">from regex</option></NativeSelect>
            {x.source === "json_path"
              ? <Input aria-label="JSON path" className="mono" style={{ width: 220 }} placeholder="data.token" value={x.path} onChange={(e) => setX({ path: e.target.value })} />
              : <Input aria-label="Regex" className="mono" style={{ width: 260 }} placeholder="id=(\d+)  (first group)" value={x.pattern} onChange={(e) => setX({ pattern: e.target.value })} />}
            <Button type="button" variant="ghost" size="sm" onClick={() => set({ extractions: step.extractions.filter((_, i) => i !== xi) })}>Remove</Button>
          </div>
        );
      })}
      <div><Button type="button" variant="secondary" size="sm" onClick={() => set({ extractions: [...step.extractions, emptyExtraction()] })}>Add extraction</Button></div>
    </Card>
  );
}

export default function ApiFlowSection() {
  const [checks, setChecks] = useState<FlowCheck[]>([]);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState<ApiFlowForm | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FlowCheck | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<Record<string, unknown> | null>(null);

  const fetchData = useCallback(async () => {
    const response = await fetch("/api/checks", { cache: "no-store" });
    if (!response.ok) { setLoadError("Could not load API flows."); return; }
    setLoadError("");
    const payload = await response.json() as { checks?: FlowCheck[] };
    setChecks((payload.checks ?? []).filter((c) => c.checkType === "api_flow"));
  }, []);
  useAutoRefresh(fetchData);

  function startEdit(c: FlowCheck) {
    setForm(configToForm(c.name, c.intervalSec, c.failureThreshold, c.config)); setEditingId(c.id); setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    setError("");
    const built = buildApiFlowBody(form);
    if (!built.body) { setError(built.error ?? "Invalid form."); return; }
    setSaving(true);
    try {
      const response = editingId
        ? await fetch(`/api/checks/${editingId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: form.name.trim(), config: buildStepsConfig(form) }) })
        : await fetch("/api/checks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(built.body) });
      const payload = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) { setError(payload?.error ?? "Could not save the flow."); return; }
      setForm(null); setEditingId(null);
      await fetchData().catch(() => undefined);
    } finally { setSaving(false); }
  }

  /** Dry run: executes the flow once on the server and shows per-step status/timing; nothing is saved. */
  async function runTest() {
    if (!form) return;
    setError(""); setTestResult(null);
    const built = buildApiFlowBody(form);
    if (!built.body) { setError(built.error ?? "Invalid form."); return; }
    setTesting(true);
    try {
      const response = await fetch("/api/checks/api-flow/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: buildStepsConfig(form), checkId: editingId }) });
      const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (!response.ok || !payload) { setError(typeof payload?.error === "string" ? payload.error : "Test run failed."); return; }
      setTestResult(payload);
    } catch { setError("Could not reach the server for the test run."); }
    finally { setTesting(false); }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const response = await fetch(`/api/checks/${deleteTarget.id}`, { method: "DELETE" });
    if (!response.ok) { const body = await response.json().catch(() => null); setLoadError(body?.error ?? "Could not remove the flow."); }
    setDeleteTarget(null);
    await fetchData().catch(() => undefined);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 16 }}>API flows (multi-step checks)</h2>
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>Chain HTTP requests, assert on each response and pass values (such as a login token) to later steps.</p>
        </div>
        <Button type="button" variant="primary" size="sm" onClick={() => { if (form) { setForm(null); setEditingId(null); } else { setForm(EMPTY_API_FLOW_FORM()); setEditingId(null); setError(""); } }}>{form ? "Cancel" : "Add API flow"}</Button>
      </div>
      {loadError && <p role="alert" style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{loadError}</p>}

      {form && (
        <Card style={{ padding: 12 }}>
          <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="form-grid-2">
              <div className="field"><Label>Flow name</Label><Input value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              {!editingId && <div className="field"><Label>Run every (seconds)</Label><Input inputMode="numeric" value={form.intervalSec} onChange={(e) => setForm({ ...form, intervalSec: e.target.value })} /></div>}
            </div>
            {!editingId && <div className="field" style={{ maxWidth: 260 }}><Label>Failures before alerting</Label><Input inputMode="numeric" value={form.failureThreshold} onChange={(e) => setForm({ ...form, failureThreshold: e.target.value })} /></div>}
            {form.steps.map((s, i) => (
              <StepEditor key={i} step={s} index={i} count={form.steps.length}
                onChange={(next) => setForm({ ...form, steps: form.steps.map((x, j) => (j === i ? next : x)) })}
                onRemove={() => setForm({ ...form, steps: form.steps.filter((_, j) => j !== i) })}
                onMove={(dir) => { const steps = [...form.steps]; const [m] = steps.splice(i, 1); steps.splice(i + dir, 0, m); setForm({ ...form, steps }); }} />
            ))}
            <div><Button type="button" variant="secondary" size="sm" disabled={form.steps.length >= 10} onClick={() => setForm({ ...form, steps: [...form.steps, emptyStep()] })}>Add step</Button></div>
            {error && <p role="alert" style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{error}</p>}
            <div style={{ display: "flex", gap: 8 }}>
              <Button type="submit" variant="primary" disabled={saving}>{saving ? "Saving..." : editingId ? "Save changes" : "Create flow"}</Button>
              <Button type="button" variant="secondary" disabled={testing} onClick={runTest}>{testing ? "Running..." : "Run now / test"}</Button>
            </div>
            {testResult && (
              <div style={{ display: "grid", gap: 6 }}>
                <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>Test run (not saved): {testResult.ok === true ? "passed" : "failed"} in {String(testResult.totalMs)} ms</p>
                <ApiFlowSteps detail={testResult} />
              </div>
            )}
          </form>
        </Card>
      )}

      {checks.length === 0 && !form && <p style={{ margin: 0, fontSize: 12, color: "var(--text-faint)" }}>No API flows yet.</p>}
      {checks.map((c) => {
        const steps = Array.isArray(c.config.steps) ? c.config.steps.length : 0;
        const message = typeof c.latestDetail?.error === "string" ? c.latestDetail.error : "";
        return (
          <Card key={c.id} style={{ padding: 12, display: "grid", gap: 8 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <StatusBadge status={c.latestStatus === "ok" ? "good" : c.latestStatus === "fail" ? "critical" : "unknown"} label={c.latestStatus ?? "pending"} />
              <strong>{c.name}</strong>
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{steps} step(s) · every {c.intervalSec}s{typeof c.latencyMs === "number" ? ` · last run ${c.latencyMs} ms` : ""}</span>
              <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
                <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "Hide steps" : "Last run"}</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => startEdit(c)}>Edit</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setDeleteTarget(c)}>Remove</Button>
              </span>
            </div>
            {message && <p style={{ margin: 0, fontSize: 12, color: "var(--critical-text)" }}>{message}</p>}
            {open === c.id && (c.latestDetail ? <ApiFlowSteps detail={c.latestDetail} /> : <p style={{ margin: 0, fontSize: 12, color: "var(--text-faint)" }}>No result yet.</p>)}
          </Card>
        );
      })}
      <ConfirmDialog
        open={deleteTarget !== null}
        title="Remove API flow"
        description={<>Remove <strong>{deleteTarget?.name}</strong>? This stops monitoring it and archives its history.</>}
        confirmLabel="Remove flow"
        confirmVariant="danger"
        onConfirm={confirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
