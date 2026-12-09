"use client";

import { useState, type ReactNode } from "react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import type { ServerDto } from "@/lib/api-types";
import { AGENT_STATUS, HEALTH_STATUS, heartbeatAgeLabel } from "@/lib/status";
import { CATEGORY_LABEL, fmtDateTime, pct } from "@/lib/ui-format";

export type HealthSubject = Pick<ServerDto, "name" | "healthStatus" | "healthReasons" | "failing" | "lastHeartbeat" | "heartbeatAgeSec" | "cpuPercent" | "memPercent" | "diskPercent" | "agentStatus">;

/**
 * Healthy = steady green dot. Unhealthy = red dot that pulses (CSS animation, disabled for prefers-reduced-motion).
 * Hover or keyboard focus opens a card with why it is unhealthy, last heartbeat, resources and agent status.
 */
export function HealthIndicator({ server, showLabel = true }: { server: HealthSubject; showLabel?: boolean }) {
  return (
    <HealthPopover server={server}>
      <span className={`health-dot ${server.healthStatus}`} aria-hidden="true" />
      {showLabel && <span className={`health-label ${server.healthStatus}`}>{(HEALTH_STATUS[server.healthStatus] ?? HEALTH_STATUS.unknown).label}</span>}
    </HealthPopover>
  );
}

/** Wraps any trigger (tile, row, dot) so hover / focus opens the health detail card (shadcn <HoverCard>; also opens on keyboard focus). */
export function HealthPopover({ server, children, className = "health-ind", block }: { server: HealthSubject; children: ReactNode; className?: string; block?: boolean }) {
  const [open, setOpen] = useState(false);
  const meta = HEALTH_STATUS[server.healthStatus] ?? HEALTH_STATUS.unknown;

  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={0} closeDelay={0}>
      <HoverCardTrigger asChild>
        <span
          className={className}
          style={block ? { display: "flex" } : undefined}
          tabIndex={0}
          role="status"
          aria-label={`${server.name}: ${meta.label}${server.healthReasons[0] ? ` — ${server.healthReasons[0]}` : ""}`}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
        >
          {children}
        </span>
      </HoverCardTrigger>
      <HoverCardContent variant="Sutra" className="health-pop" role="tooltip" side="bottom" align="start" sideOffset={8} collisionPadding={12}>
        <h4>{server.name} — {meta.label}</h4>
        {server.healthStatus === "unhealthy" && (
          <>
            {server.healthReasons.length > 0 && <ul>{server.healthReasons.slice(0, 5).map((r, i) => <li key={i}>{r}</li>)}</ul>}
            {server.failing.length > 0 && (
              <>
                <div className="muted" style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".06em" }}>Failing ({server.failing.length})</div>
                <ul>{server.failing.slice(0, 6).map((f) => <li key={f.checkId}>{f.name} <span className="muted">· {CATEGORY_LABEL[f.category]}</span></li>)}{server.failing.length > 6 && <li className="muted">+{server.failing.length - 6} more</li>}</ul>
              </>
            )}
          </>
        )}
        {server.healthStatus === "healthy" && <div className="muted" style={{ marginBottom: 6 }}>All active checks are passing.</div>}
        <dl className="kv">
          <dt>Agent</dt><dd>{(AGENT_STATUS[server.agentStatus] ?? AGENT_STATUS.pending).label}</dd>
          <dt>Last heartbeat</dt><dd>{fmtDateTime(server.lastHeartbeat)} ({heartbeatAgeLabel(server.heartbeatAgeSec)})</dd>
          <dt>CPU</dt><dd>{pct(server.cpuPercent)}</dd>
          <dt>Memory</dt><dd>{pct(server.memPercent)}</dd>
          <dt>Disk</dt><dd>{pct(server.diskPercent)}</dd>
        </dl>
      </HoverCardContent>
    </HoverCard>
  );
}
