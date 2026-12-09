"use client";

import "./f04.css";
import { IconClock } from "@/components/icons";
import { formatSnoozeUntil } from "@/lib/features/f04-snooze";

/** "Snoozed until 14:30" — render only while the snooze is in effect (see isSnoozed). */
export function SnoozedBadge({ until, now }: { until: string; now?: number | null }) {
  const label = formatSnoozeUntil(until, now ?? undefined);
  return (
    <span className="f04-badge" title={`Snoozed until ${new Date(until).toLocaleString()}: no new incident, reminder, escalation or failure alert until then. Results are still recorded.`}>
      <IconClock className="icon-svg" /> Snoozed until {label}
    </span>
  );
}
