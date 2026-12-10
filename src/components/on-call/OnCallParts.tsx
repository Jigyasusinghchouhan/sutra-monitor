"use client";

import { fmtDateTime } from "@/lib/ui-format";

export type TimelineSegment = { start: string; end: string; userId: string; email: string; source: string };

const hue = (index: number) => `hsl(${(index * 67 + 210) % 360} 55% 48%)`;

/** "On call now" chip. */
export function OnCallChip({ email, override = false }: { email: string | null; override?: boolean }) {
  if (!email) return <span className="muted" style={{ fontSize: 12.5 }}>Nobody is on call right now</span>;
  return (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center", padding: "2px 10px", borderRadius: 999, background: "color-mix(in srgb, var(--status-good, #16a34a) 15%, transparent)", border: "1px solid var(--status-good, #16a34a)", fontSize: 12.5 }}>
      <strong>On call now</strong> {email}{override ? " (override)" : ""}
    </span>
  );
}

/** Four-week strip: one coloured block per on-call stretch, week gridlines and a marker for now. Overrides are hatched. */
export function OnCallTimeline({ segments, order }: { segments: TimelineSegment[]; order: string[] }) {
  if (segments.length === 0) return <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>Nobody is scheduled in the next 4 weeks.</p>;
  const from = new Date(segments[0].start).getTime();
  // eslint-disable-next-line react-hooks/purity -- the timeline is positioned relative to the current time
  const start = Math.min(from, Date.now());
  const end = start + 28 * 86_400_000;
  const pct = (t: number) => `${Math.max(0, Math.min(100, ((t - start) / (end - start)) * 100))}%`;
  const users = [...new Map(segments.map((s) => [s.userId, s.email])).entries()];
  const colorOf = (id: string) => hue(Math.max(0, order.indexOf(id)));
  return (
    <div>
      <div role="img" aria-label="On-call timeline for the next four weeks" style={{ position: "relative", height: 34, background: "var(--surface-2, rgba(127,127,127,.12))", borderRadius: 6, overflow: "hidden" }}>
        {segments.map((s) => {
          const l = new Date(s.start).getTime(); const r = new Date(s.end).getTime();
          return (
            <div key={`${s.start}-${s.userId}`} title={`${s.email}: ${fmtDateTime(s.start)} to ${fmtDateTime(s.end)}${s.source === "override" ? " (override)" : ""}`}
              style={{ position: "absolute", top: 0, bottom: 0, left: pct(l), width: `calc(${pct(r)} - ${pct(l)})`, background: colorOf(s.userId), borderRight: "1px solid rgba(0,0,0,.35)",
                backgroundImage: s.source === "override" ? "repeating-linear-gradient(45deg, rgba(255,255,255,.28) 0 4px, transparent 4px 8px)" : undefined }} />
          );
        })}
        {[7, 14, 21].map((d) => <div key={d} style={{ position: "absolute", top: 0, bottom: 0, left: pct(start + d * 86_400_000), borderLeft: "1px dashed rgba(255,255,255,.5)" }} />)}
        {/* eslint-disable-next-line react-hooks/purity -- the timeline is positioned relative to the current time */}
        <div title="Now" style={{ position: "absolute", top: 0, bottom: 0, left: pct(Date.now()), borderLeft: "2px solid var(--text-primary, #fff)" }} />
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginTop: 2 }} className="muted">
        {[0, 1, 2, 3].map((w) => <span key={w}>{new Date(start + w * 7 * 86_400_000).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>)}
        <span>{new Date(end).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
      </div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 12, marginTop: 6 }}>
        {users.map(([id, email]) => <span key={id} style={{ display: "inline-flex", gap: 5, alignItems: "center" }}><span style={{ width: 10, height: 10, borderRadius: 2, background: colorOf(id) }} />{email}</span>)}
        <span className="muted">Hatched = override</span>
      </div>
    </div>
  );
}
