"use client";

import { useEffect, useMemo, useState } from "react";
import { api, type NotificationScheduleView } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { ToggleSwitch } from "@/components/ToggleSwitch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { CardHeader, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DAY_LABELS, DEFAULT_TIMEZONE, type NotificationSchedule } from "../../../apps/worker/src/notification-schedule";

const COMMON_ZONES = ["Asia/Kolkata", "UTC", "Asia/Dubai", "Asia/Singapore", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Australia/Sydney"];
const allZones = (): string[] => { try { return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? COMMON_ZONES; } catch { return COMMON_ZONES; } };

/** Per-server working hours for alert notifications. Outside them, Teams / e-mail / Power Automate messages are discarded; monitoring and incidents carry on. */
export function NotificationScheduleCard({ serverId, serverName, canEdit, onSaved }: { serverId: string; serverName: string; canEdit: boolean; onSaved?: () => void }) {
  const live = useLiveData(() => api.notificationSchedule(serverId), `notif-schedule:${serverId}`);
  const [draft, setDraft] = useState<NotificationSchedule | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const zones = useMemo(() => { const z = new Set([...COMMON_ZONES, ...allZones()]); if (draft) z.add(draft.timezone); return [...z]; }, [draft]);

  useEffect(() => { if (live.data && !draft) setDraft(live.data.schedule); }, [live.data, draft]);
  const view: NotificationScheduleView | null = live.data;
  const dirty = Boolean(view && draft && JSON.stringify(view.schedule) !== JSON.stringify(draft));

  async function save() {
    if (!draft) return;
    setBusy(true); setMessage(null);
    try {
      const saved = await api.saveNotificationSchedule(serverId, draft);
      setDraft(saved.schedule); await live.reload(); onSaved?.();
      setMessage({ tone: "good", text: saved.schedule.enabled ? `Saved. Notifications for ${serverName} are sent ${saved.description}.` : "Saved. Scheduling is off: notifications are sent at all times." });
    } catch (e) { setMessage({ tone: "critical", text: e instanceof Error ? e.message : "Could not save the schedule." }); }
    finally { setBusy(false); }
  }
  const toggleDay = (d: number) => setDraft((s) => (s ? { ...s, days: s.days.includes(d) ? s.days.filter((x) => x !== d) : [...s.days, d].sort((a, b) => a - b) } : s));
  const set = (p: Partial<NotificationSchedule>) => setDraft((s) => (s ? { ...s, ...p } : s));
  const overnight = Boolean(draft && draft.start > draft.end);
  const invalid = !draft || draft.days.length === 0 || draft.start === draft.end;

  return (
    <section className="card" aria-label="Notification schedule">
      <CardHeader>
        <h2>Notification schedule</h2>
        {view?.schedule.enabled && <Badge variant="chip">{view.paused ? "Notifications paused now" : "Notifications active now"}</Badge>}
      </CardHeader>
      <CardContent style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p className="cell-sub" style={{ margin: 0 }}>
          Choose when alerts for <strong>{serverName}</strong> may be sent to Teams, e-mail and Power Automate. Outside these hours <strong>all</strong> alert notifications, including critical ones,
          are discarded: they are not held and nothing is sent when working hours resume. Monitoring, incidents, the dashboard and the TV are not affected.
        </p>
        {live.error && !view && <div className="banner banner-warning" role="status">Could not load the schedule: {live.error}</div>}
        {draft && (
          <>
            <div className="list-row" style={{ padding: 0 }}>
              <div className="grow"><strong style={{ fontSize: 13 }}>Use a notification schedule</strong><span className="cell-sub">Off = notifications are sent at all times, as before.</span></div>
              <ToggleSwitch checked={draft.enabled} label="Use a notification schedule" disabled={!canEdit || busy} onChange={(v) => set({ enabled: v })} />
            </div>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              <div className="field"><Label htmlFor={`ns-start-${serverId}`}>Working hours start</Label><Input id={`ns-start-${serverId}`} type="time" value={draft.start} disabled={!canEdit || busy} onChange={(e) => set({ start: e.target.value })} /></div>
              <div className="field"><Label htmlFor={`ns-end-${serverId}`}>Working hours end</Label><Input id={`ns-end-${serverId}`} type="time" value={draft.end} disabled={!canEdit || busy} onChange={(e) => set({ end: e.target.value })} /></div>
              <div className="field" style={{ minWidth: 220 }}>
                <Label htmlFor={`ns-tz-${serverId}`}>Timezone</Label>
                <NativeSelect id={`ns-tz-${serverId}`} value={draft.timezone} disabled={!canEdit || busy} onChange={(e) => set({ timezone: e.target.value })}>
                  {zones.map((z) => <NativeSelectOption key={z} value={z}>{z === DEFAULT_TIMEZONE ? `${z} (IST)` : z}</NativeSelectOption>)}
                </NativeSelect>
              </div>
            </div>
            <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="cell-sub" style={{ marginBottom: 6 }}>Working days</legend>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {DAY_LABELS.map((label, i) => (
                  <Button key={label} type="button" size="sm" variant={draft.days.includes(i + 1) ? "primary" : "secondary"} aria-pressed={draft.days.includes(i + 1)} disabled={!canEdit || busy} onClick={() => toggleDay(i + 1)}>{label}</Button>
                ))}
              </div>
            </fieldset>
            {overnight && <p className="cell-sub" style={{ margin: 0 }}>Overnight period: {draft.start} to {draft.end} the next morning. It belongs to the day it starts on (a Friday 22:00 to 07:00 period runs until Saturday morning).</p>}
            {draft.days.length === 0 && <p className="cell-sub" style={{ margin: 0, color: "var(--critical-text)" }}>Pick at least one working day.</p>}
            {draft.start === draft.end && <p className="cell-sub" style={{ margin: 0, color: "var(--critical-text)" }}>Start and end must differ.</p>}
            {view && <p className="cell-sub" style={{ margin: 0 }}>Now: {DAY_LABELS[view.localNow.weekday - 1]} {view.localNow.time} in {draft.timezone}.{view.schedule.enabled ? (view.paused ? " Alerts are currently NOT being sent. The server's health is still monitored and shown as usual." : " Alerts are being sent.") : ""}</p>}
            {message && <div className={`banner banner-${message.tone}`} role="status" style={{ margin: 0 }}>{message.text}</div>}
            {canEdit
              ? <div><Button type="button" variant="primary" disabled={!dirty || invalid || busy} onClick={() => void save()}>{busy ? "Saving…" : "Save schedule"}</Button></div>
              : <p className="cell-sub" style={{ margin: 0 }}>Only administrators can change the schedule.</p>}
          </>
        )}
      </CardContent>
    </section>
  );
}
