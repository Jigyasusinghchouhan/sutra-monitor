"use client";

import Link from "next/link";
import type { DashboardSummaryDto } from "@/lib/api-types";
import { IconAlertTriangle, IconCheckCircle } from "@/components/icons";
import { Skeleton } from "@/components/ui/skeleton";

type Part = { text: string; href: string };

/** Top-of-page answer to "is anything wrong right now?", built only from the live summary counts. */
export function StatusBanner({ summary, websitesDown, error }: { summary: DashboardSummaryDto | null; websitesDown: number; error: string | null }) {
  if (!summary) {
    if (error) return null; // the page shows its own error banner with Retry
    return <Skeleton style={{ height: 48, borderRadius: 8, marginBottom: 14 }} aria-label="Loading status" />;
  }
  const parts: Part[] = [];
  const { incidents, servers, agents, checks } = summary;
  if (incidents.open > 0) parts.push({ text: `${incidents.open} open ${incidents.open === 1 ? "incident" : "incidents"}${incidents.critical > 0 ? ` (${incidents.critical} critical)` : ""}`, href: "/incidents?tab=Active" });
  if (agents.offline > 0) parts.push({ text: `${agents.offline} ${agents.offline === 1 ? "server" : "servers"} offline`, href: "/servers" });
  if (servers.unhealthy > 0) parts.push({ text: `${servers.unhealthy} unhealthy`, href: "/servers?health=unhealthy" });
  if (checks.failing > 0) parts.push({ text: `${checks.failing} failing ${checks.failing === 1 ? "check" : "checks"}`, href: "/websites?status=Down" });
  if (websitesDown > 0) parts.push({ text: `${websitesDown} ${websitesDown === 1 ? "website" : "websites"} down`, href: "/websites?status=Down" });

  const critical = incidents.critical > 0 || agents.offline > 0 || servers.unhealthy > 0 || websitesDown > 0;
  const bad = parts.length > 0;
  const stale = agents.stale > 0;

  if (!bad) {
    return (
      <div role="status" className={`banner ${stale ? "banner-warning" : "banner-good"}`} style={{ fontSize: 14, padding: "12px 16px" }}>
        <IconCheckCircle className="icon-svg" />
        <strong>{stale ? "No active problems" : "All systems operational"}</strong>
        {stale && <span>· {agents.stale} {agents.stale === 1 ? "agent is" : "agents are"} slow to report</span>}
        {servers.total === 0 && <span>· no servers monitored yet</span>}
      </div>
    );
  }
  return (
    <div role="alert" className={`banner ${critical ? "banner-critical" : "banner-warning"}`} style={{ fontSize: 14, padding: "12px 16px", flexWrap: "wrap" }}>
      <IconAlertTriangle className="icon-svg" />
      <strong>{critical ? "Action needed:" : "Attention:"}</strong>
      <span style={{ display: "inline-flex", flexWrap: "wrap", gap: "2px 6px" }}>
        {parts.map((p, i) => (
          <span key={p.text}>
            <Link href={p.href} className="underline underline-offset-2 font-semibold">{p.text}</Link>
            {i < parts.length - 1 && ","}
          </span>
        ))}
      </span>
    </div>
  );
}
