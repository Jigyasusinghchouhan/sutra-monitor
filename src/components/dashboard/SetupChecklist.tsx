"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { DashboardSummaryDto } from "@/lib/api-types";
import { sharedJson } from "@/lib/api-client";
import { Panel } from "@/components/ui";
import { IconCheckCircle } from "@/components/icons";

type Step = { id: string; label: string; hint: string; href: string; done: boolean };

/** Getting-started checklist driven by real counts. Hides itself once every step is complete. */
export function SetupChecklist({ summary }: { summary: DashboardSummaryDto | null }) {
  // null = still loading / not permitted (non-admins cannot list channels): the step is then omitted rather than guessed.
  const [channelCount, setChannelCount] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    void sharedJson("/notification-channels").then((r) => {
      if (alive && r.ok && Array.isArray(r.data?.channels)) setChannelCount(r.data.channels.length);
    });
    return () => { alive = false; };
  }, []);

  if (!summary) return null;
  const steps: Step[] = [
    { id: "server", label: "Create your first server", hint: "Register a host you want to monitor.", href: "/servers", done: summary.servers.total > 0 },
    { id: "agent", label: "Enroll an agent", hint: "Install the agent so the server reports health and metrics.", href: "/servers", done: summary.agents.connected + summary.agents.stale > 0 },
    ...(channelCount == null ? [] : [{ id: "channel", label: "Add an alert channel", hint: "Get notified in Slack, Teams, email or a webhook.", href: "/configuration?tab=notifications", done: channelCount > 0 }]),
    { id: "check", label: "Add a check", hint: "Monitor a service, website or heartbeat.", href: "/configuration?tab=checks", done: summary.checks.total > 0 },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;

  return (
    <Panel title="Get set up" count={`${doneCount}/${steps.length}`}>
      <ol style={{ display: "grid", gap: 8, listStyle: "none", margin: 0, padding: 0 }}>
        {steps.map((s) => (
          <li key={s.id} style={{ alignItems: "center", display: "flex", gap: 10 }}>
            {s.done
              ? <IconCheckCircle className="icon-svg" style={{ color: "var(--good-text)", height: 16, width: 16 }} />
              : <span aria-hidden="true" style={{ border: "2px solid var(--border-strong)", borderRadius: "50%", height: 16, width: 16, flexShrink: 0 }} />}
            <span style={{ flex: 1 }}>
              {s.done
                ? <span style={{ color: "var(--text-faint)", textDecoration: "line-through" }}>{s.label}</span>
                : <Link href={s.href} style={{ fontWeight: 600 }}>{s.label}</Link>}
              {!s.done && <span style={{ color: "var(--text-faint)", fontSize: 12 }}> · {s.hint}</span>}
              <span className="sr-only">{s.done ? " (done)" : " (to do)"}</span>
            </span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}
