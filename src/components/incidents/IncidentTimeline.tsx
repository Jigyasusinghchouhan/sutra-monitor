"use client";

import { IconAlertCircle, IconBell, IconCheckCircle, IconClock, IconFileText, IconUsers } from "@/components/icons";

export type TimelineEvent = { at: string; kind: "opened" | "notification" | "ack" | "escalated" | "update" | "root_cause" | "resolved"; label: string; detail?: string };

const ICON = { opened: IconAlertCircle, notification: IconBell, ack: IconClock, escalated: IconAlertCircle, update: IconFileText, root_cause: IconFileText, resolved: IconCheckCircle } as const;
const COLOR = { opened: "var(--critical-text)", notification: "var(--text-faint)", ack: "var(--warning-text)", escalated: "var(--critical-text)", update: "var(--info-text)", root_cause: "var(--info-text)", resolved: "var(--good-text)" } as const;

/** Chronological incident timeline: each event has an icon and a text label, never colour alone. */
export function IncidentTimeline({ events }: { events: TimelineEvent[] }) {
  const sorted = [...events].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  return (
    <ol style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Incident timeline">
      {sorted.map((e, i) => {
        const Icon = ICON[e.kind] ?? IconUsers;
        const last = i === sorted.length - 1;
        return (
          <li key={`${e.kind}-${e.at}-${i}`} style={{ display: "grid", gridTemplateColumns: "28px 1fr", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
              <Icon className="icon-svg" aria-hidden style={{ width: 16, height: 16, color: COLOR[e.kind], flexShrink: 0 }} />
              {!last && <div style={{ flex: 1, width: 1, background: "var(--border)", marginTop: 2 }} />}
            </div>
            <div style={{ paddingBottom: 14 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700 }}>{e.label}</div>
              <time dateTime={e.at} className="mono" style={{ color: "var(--text-faint)", fontSize: 11 }}>{new Date(e.at).toLocaleString()}</time>
              {e.detail && <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 2, whiteSpace: "pre-wrap" }}>{e.detail}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
