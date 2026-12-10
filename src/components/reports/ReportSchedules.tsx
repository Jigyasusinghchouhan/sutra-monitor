"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { EmptyState, ErrorState, Panel } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ConfirmDialog } from "@/components/ConfirmDialog";

type Schedule = { id: string; name: string; cadence: "weekly" | "monthly"; recipients: string[]; enabled: boolean; nextRunAt: string; lastRunAt: string | null; lastStatus: "sent" | "failed" | null; lastError: string | null; sendPending: boolean };

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.success) throw new Error(json?.message ?? `Request failed (${response.status})`);
  return json.data;
}

export default function ReportSchedules() {
  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [cadence, setCadence] = useState<"weekly" | "monthly">("weekly");
  const [recipients, setRecipients] = useState("");
  const [deleting, setDeleting] = useState<Schedule | null>(null);

  const load = useCallback(async () => {
    try { setSchedules((await call("GET", "/api/reports/schedules")).schedules); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load schedules."); }
  }, []);
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 15_000); return () => window.clearInterval(t); }, [load]);

  async function act(fn: () => Promise<unknown>) {
    setActionError(null);
    try { await fn(); await load(); } catch (e) { setActionError(e instanceof Error ? e.message : "Action failed."); }
  }
  async function create(event: FormEvent) {
    event.preventDefault();
    await act(async () => { await call("POST", "/api/reports/schedules", { name, cadence, recipients }); setName(""); setRecipients(""); });
  }

  return (
    <Panel title="Scheduled email reports" sub="Weekly reports cover the previous 7 days (Mondays 07:00 UTC); monthly reports cover the previous calendar month (1st, 07:00 UTC). Requires SMTP under Configuration > Notifications.">
      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {actionError && <p role="alert" style={{ color: "var(--danger, #b42318)" }}>{actionError}</p>}
      {!error && (
        <form onSubmit={(e) => void create(e)} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end", marginBottom: 12 }}>
          <label>Name<Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="Weekly uptime digest" /></label>
          <label>Cadence
            <NativeSelect value={cadence} onChange={(e) => setCadence(e.target.value as "weekly" | "monthly")}>
              <NativeSelectOption value="weekly">Weekly</NativeSelectOption>
              <NativeSelectOption value="monthly">Monthly</NativeSelectOption>
            </NativeSelect>
          </label>
          <label>Recipients<Input value={recipients} onChange={(e) => setRecipients(e.target.value)} required placeholder="ops@example.com, cto@example.com" style={{ minWidth: 280 }} /></label>
          <Button type="submit">Create schedule</Button>
        </form>
      )}
      {schedules && schedules.length === 0 && <EmptyState title="No schedules" body="Create one above to receive uptime reports by email." compact />}
      {schedules && schedules.map((s) => (
        <div key={s.id} style={{ display: "flex", gap: 12, justifyContent: "space-between", flexWrap: "wrap", padding: "8px 0", borderTop: "1px solid var(--border, #e5e3ee)" }}>
          <div>
            <strong>{s.name}</strong> <span className="muted">({s.cadence}{s.enabled ? "" : ", paused"})</span>
            <div className="muted">{s.recipients.join(", ")}</div>
            <div className="muted">Next run {s.enabled ? s.nextRunAt.slice(0, 16).replace("T", " ") + " UTC" : "paused"}
              {s.sendPending ? " · test send queued" : ""}
              {s.lastStatus ? ` · last ${s.lastStatus} ${s.lastRunAt?.slice(0, 16).replace("T", " ")} UTC` : ""}</div>
            {s.lastStatus === "failed" && s.lastError && <div role="alert" style={{ color: "var(--danger, #b42318)" }}>{s.lastError}</div>}
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "start" }}>
            <Button variant="outline" size="sm" disabled={s.sendPending} onClick={() => void act(() => call("POST", `/api/reports/schedules/${s.id}/send`))}>Send now</Button>
            <Button variant="outline" size="sm" onClick={() => void act(() => call("PATCH", `/api/reports/schedules/${s.id}`, { enabled: !s.enabled }))}>{s.enabled ? "Pause" : "Resume"}</Button>
            <Button variant="outline" size="sm" onClick={() => setDeleting(s)}>Delete</Button>
          </div>
        </div>
      ))}
      <ConfirmDialog open={!!deleting} title="Delete schedule?" description={deleting ? `"${deleting.name}" will stop sending reports.` : ""} confirmLabel="Delete" onClose={() => setDeleting(null)}
        onConfirm={() => { const s = deleting; setDeleting(null); if (s) void act(() => call("DELETE", `/api/reports/schedules/${s.id}`)); }} />
    </Panel>
  );
}
