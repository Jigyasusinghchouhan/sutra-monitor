"use client";

import { useMemo } from "react";

export type UptimeKumaHeartbeatsProps = {
  history: (number | null)[];
  className?: string;
};

/**
 * Uptime Kuma signature 30-day heartbeat bar (interactive ticks).
 * Renders 30 vertical rounded pills showing daily uptime with tooltips and hover state.
 */
export function UptimeKumaHeartbeats({ history, className }: UptimeKumaHeartbeatsProps) {
  // Ensure we always have 30 bars, oldest to newest
  const ticks = useMemo(() => {
    const targetLength = 30;
    const items = [...history];
    while (items.length < targetLength) {
      items.unshift(null);
    }
    const sliced = items.slice(-targetLength);

    const now = new Date();
    return sliced.map((val, idx) => {
      const daysAgo = targetLength - 1 - idx;
      const d = new Date(now);
      d.setUTCDate(d.getUTCDate() - daysAgo);
      const dateLabel = d.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });

      let tone: "good" | "degraded" | "warning" | "critical" | "empty" = "empty";
      let statusText = "No checks recorded";

      if (val !== null) {
        if (val === 100) {
          tone = "good";
          statusText = "100% uptime (Healthy)";
        } else if (val >= 98) {
          tone = "degraded";
          statusText = `${val.toFixed(1)}% uptime`;
        } else if (val > 0) {
          tone = "warning";
          statusText = `${val.toFixed(1)}% uptime (Incidents)`;
        } else {
          tone = "critical";
          statusText = "0% uptime (Down)";
        }
      }

      return {
        key: `${dateLabel}-${idx}`,
        dateLabel,
        daysAgo,
        val,
        tone,
        statusText,
      };
    });
  }, [history]);

  return (
    <div className={`uk-heartbeat-container ${className ?? ""}`}>
      <div className="uk-heartbeat-strip" role="group" aria-label="30-day uptime heartbeat history">
        {ticks.map((t) => (
          <div
            key={t.key}
            className={`uk-heartbeat-tick uk-hb--${t.tone}`}
            title={`${t.dateLabel} (${t.daysAgo === 0 ? "Today" : `${t.daysAgo}d ago`}): ${t.statusText}`}
          />
        ))}
      </div>
      <div className="uk-heartbeat-footer">
        <span className="uk-heartbeat-period">30 days ago</span>
        <span className="uk-heartbeat-period">Today</span>
      </div>
    </div>
  );
}
