"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Panel, EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { OnCallChip, OnCallTimeline, type TimelineSegment } from "@/components/on-call/OnCallParts";
import { fmtDateTime } from "@/lib/ui-format";

type Person = { id: string; email: string };
type Schedule = {
  id: string; name: string; timezone: string; rotation: "daily" | "weekly"; handoffTime: string; handoffWeekday: number; anchorDate: string; hasIcalToken: boolean;
  participants: Person[];
  onCallNow: { userId: string; email: string; source: string; until: string } | null;
  onCallNext: { userId: string; email: string; source: string; start: string; end: string } | null;
  overrides: Array<{ id: string; userId: string; email: string; startsAt: string; endsAt: string; reason: string | null }>;
  timeline: TimelineSegment[];
};
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

async function call(method: string, url: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { ok: response.ok, data: await response.json().catch(() => null) };
}

export default function OnCallPage() {
  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [people, setPeople] = useState<Person[] | null>(null); // null = not allowed to manage
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const [s, p] = await Promise.all([fetch("/api/on-call"), fetch("/api/on-call/people")]);
      if (!s.ok) throw new Error(((await s.json().catch(() => null)) as { error?: string } | null)?.error ?? "Could not load on-call schedules.");
      setSchedules(((await s.json()) as { schedules: Schedule[] }).schedules);
      setPeople(p.ok ? ((await p.json()) as { people: Person[] }).people : null);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load on-call schedules."); }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 60_000); return () => clearInterval(t); }, [load]);

  async function run(action: () => Promise<{ ok: boolean; data: Record<string, unknown> | null }>, success: string) {
    setMessage("");
    const r = await action();
    setMessage(r.ok ? success : String(r.data?.error ?? "Request failed."));
    if (r.ok) await load();
    return r;
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!schedules) return <Skeleton height={160} />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div role="status" style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>{message}</div>
      {schedules.length === 0 && <EmptyState title="No on-call schedules" description={people ? "Create a rotation below, then point an escalation policy step at it." : "An administrator has not set up an on-call rotation yet."} />}
      {schedules.map((s) => <ScheduleCard key={s.id} s={s} people={people} run={run} />)}
      {people && <NewSchedule people={people} run={run} />}
    </div>
  );
}

function ScheduleCard({ s, people, run }: { s: Schedule; people: Person[] | null; run: (a: () => Promise<{ ok: boolean; data: Record<string, unknown> | null }>, ok: string) => Promise<{ ok: boolean; data: Record<string, unknown> | null }> }) {
  const [ov, setOv] = useState({ userId: "", startsAt: "", endsAt: "", reason: "" });
  const [feed, setFeed] = useState<string | null>(null);
  const order = useMemo(() => s.participants.map((p) => p.id), [s.participants]);
  const feedUrl = (token: string) => `${window.location.origin}/api/on-call/${s.id}/ical?token=${token}`;
  const cadence = s.rotation === "daily" ? `Daily at ${s.handoffTime}` : `Weekly, ${WEEKDAYS[s.handoffWeekday]} ${s.handoffTime}`;

  async function addOverride() {
    const startsAt = new Date(ov.startsAt); const endsAt = new Date(ov.endsAt);
    const r = await run(() => call("POST", `/api/on-call/${s.id}/overrides`, { userId: ov.userId, startsAt: Number.isNaN(startsAt.getTime()) ? "" : startsAt.toISOString(), endsAt: Number.isNaN(endsAt.getTime()) ? "" : endsAt.toISOString(), reason: ov.reason }), "Override added.");
    if (r.ok) setOv({ userId: "", startsAt: "", endsAt: "", reason: "" });
  }
  async function rotate() {
    if (s.hasIcalToken && !window.confirm("Issue a new calendar link? The current link stops working.")) return;
    const r = await run(() => call("POST", `/api/on-call/${s.id}/ical-token`), "Calendar link created.");
    if (r.ok) setFeed(feedUrl(String(r.data?.icalToken ?? "")));
  }

  return (
    <Panel title={s.name} sub={`${cadence} · ${s.timezone}`} actions={people && (
      <Button type="button" variant="secondary" size="sm" onClick={() => { if (window.confirm(`Delete schedule "${s.name}"? Escalation steps that use it are removed too.`)) void run(() => call("DELETE", `/api/on-call/${s.id}`), "Schedule deleted."); }}>Delete</Button>
    )}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center", fontSize: 12.5 }}>
          <OnCallChip email={s.onCallNow?.email ?? null} override={s.onCallNow?.source === "override"} />
          {s.onCallNow && <span className="muted">until {fmtDateTime(s.onCallNow.until)}</span>}
          {s.onCallNext && <span>Next: <strong>{s.onCallNext.email}</strong> from {fmtDateTime(s.onCallNext.start)}</span>}
        </div>
        <OnCallTimeline segments={s.timeline} order={order} />

        <div style={{ fontSize: 12.5 }}>
          <strong>Rotation order:</strong> {s.participants.map((p, i) => `${i + 1}. ${p.email}`).join("  ·  ")}
        </div>

        <div>
          <strong style={{ fontSize: 12.5 }}>Overrides</strong>
          {s.overrides.length === 0 && <p className="muted" style={{ fontSize: 12.5, margin: "4px 0" }}>No upcoming overrides.</p>}
          {s.overrides.map((o) => (
            <div key={o.id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 12.5, marginTop: 4 }}>
              <span><strong>{o.email}</strong> {fmtDateTime(o.startsAt)} to {fmtDateTime(o.endsAt)}</span>
              {o.reason && <span className="muted">{o.reason}</span>}
              {people && <Button type="button" variant="secondary" size="sm" onClick={() => void run(() => call("DELETE", `/api/on-call/${s.id}/overrides/${o.id}`), "Override removed.")}>Remove</Button>}
            </div>
          ))}
          {people && (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end", marginTop: 8 }}>
              <div className="field"><Label>Covered by</Label>
                <NativeSelect value={ov.userId} onChange={(e) => setOv({ ...ov, userId: e.target.value })}>
                  <NativeSelectOption value="">Choose a person…</NativeSelectOption>
                  {people.map((p) => <NativeSelectOption key={p.id} value={p.id}>{p.email}</NativeSelectOption>)}
                </NativeSelect></div>
              <div className="field"><Label>From</Label><Input type="datetime-local" value={ov.startsAt} onChange={(e) => setOv({ ...ov, startsAt: e.target.value })} /></div>
              <div className="field"><Label>Until</Label><Input type="datetime-local" value={ov.endsAt} onChange={(e) => setOv({ ...ov, endsAt: e.target.value })} /></div>
              <div className="field"><Label>Reason (optional)</Label><Input value={ov.reason} maxLength={200} onChange={(e) => setOv({ ...ov, reason: e.target.value })} placeholder="Swap, vacation…" /></div>
              <Button type="button" variant="primary" size="sm" onClick={() => void addOverride()}>Add override</Button>
            </div>
          )}
        </div>

        {people && (
          <div style={{ fontSize: 12.5, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <Button type="button" variant="secondary" size="sm" onClick={() => void rotate()}>{s.hasIcalToken ? "New calendar link" : "Create calendar link"}</Button>
            {feed ? <span>Subscribe in your calendar app (shown once): <code className="mono" style={{ wordBreak: "break-all" }}>{feed}</code></span>
              : <span className="muted">Calendar (iCal) feed. The secret link is shown only when it is created.</span>}
          </div>
        )}
      </div>
    </Panel>
  );
}

function NewSchedule({ people, run }: { people: Person[]; run: (a: () => Promise<{ ok: boolean; data: Record<string, unknown> | null }>, ok: string) => Promise<{ ok: boolean; data: Record<string, unknown> | null }> }) {
  const [name, setName] = useState("");
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [rotation, setRotation] = useState<"daily" | "weekly">("weekly");
  const [handoffTime, setHandoffTime] = useState("09:00");
  const [handoffWeekday, setHandoffWeekday] = useState(1);
  const [anchorDate, setAnchorDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [chosen, setChosen] = useState<string[]>([]);
  const [feed, setFeed] = useState<string | null>(null);
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const move = (id: string, d: -1 | 1) => setChosen((c) => { const i = c.indexOf(id); const j = i + d; if (i < 0 || j < 0 || j >= c.length) return c; const n = [...c]; [n[i], n[j]] = [n[j], n[i]]; return n; });

  async function create() {
    const r = await run(() => call("POST", "/api/on-call", { name, timezone, rotation, handoffTime, handoffWeekday, anchorDate, participants: chosen }), "Schedule created.");
    if (r.ok) { setName(""); setChosen([]); setFeed(`/api/on-call/${String(r.data?.id)}/ical?token=${String(r.data?.icalToken)}`); }
  }
  const emailOf = (id: string) => people.find((p) => p.id === id)?.email ?? id;

  return (
    <Panel title="New schedule" sub="People take turns in the order listed. Handoffs happen at the same local time in the schedule's timezone, daylight saving included.">
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="field"><Label>Name</Label><Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Production on-call" /></div>
          <div className="field"><Label>Timezone (IANA)</Label><Input value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="Asia/Kolkata" /></div>
          <div className="field"><Label>Rotation</Label>
            <NativeSelect value={rotation} onChange={(e) => setRotation(e.target.value as "daily" | "weekly")}>
              <NativeSelectOption value="weekly">Weekly</NativeSelectOption><NativeSelectOption value="daily">Daily</NativeSelectOption>
            </NativeSelect></div>
          {rotation === "weekly" && <div className="field"><Label>Handoff day</Label>
            <NativeSelect value={String(handoffWeekday)} onChange={(e) => setHandoffWeekday(Number(e.target.value))}>
              {WEEKDAYS.map((d, i) => <NativeSelectOption key={d} value={String(i)}>{d}</NativeSelectOption>)}
            </NativeSelect></div>}
          <div className="field"><Label>Handoff time</Label><Input type="time" value={handoffTime} onChange={(e) => setHandoffTime(e.target.value)} /></div>
          <div className="field"><Label>Starts on</Label><Input type="date" value={anchorDate} onChange={(e) => setAnchorDate(e.target.value)} /></div>
        </div>
        <div>
          <Label>Participants (tick to add; use the arrows to set the order)</Label>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 12.5, marginTop: 4 }}>
            {people.map((p) => <label key={p.id} style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={chosen.includes(p.id)} onChange={() => toggle(p.id)} /> {p.email}</label>)}
          </div>
          {chosen.length > 0 && (
            <ol style={{ margin: "8px 0 0", paddingLeft: 20, fontSize: 12.5 }}>
              {chosen.map((id) => (
                <li key={id}>{emailOf(id)} <Button type="button" variant="secondary" size="sm" onClick={() => move(id, -1)} aria-label={`Move ${emailOf(id)} up`}>Up</Button> <Button type="button" variant="secondary" size="sm" onClick={() => move(id, 1)} aria-label={`Move ${emailOf(id)} down`}>Down</Button></li>
              ))}
            </ol>
          )}
        </div>
        <div><Button type="button" variant="primary" size="sm" onClick={() => void create()}>Create schedule</Button></div>
        {feed && <p style={{ fontSize: 12.5, margin: 0 }}>Calendar feed (shown once): <code className="mono" style={{ wordBreak: "break-all" }}>{window.location.origin}{feed}</code></p>}
      </div>
    </Panel>
  );
}
