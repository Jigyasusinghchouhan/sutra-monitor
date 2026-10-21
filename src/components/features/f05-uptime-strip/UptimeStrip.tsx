"use client";

import { useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { emptySeries, formatUptimePct, hourRangeLabel, overallUptime, uptimeTone, type UptimePoint } from "@/lib/features/f05-uptime";
import { useUptimeStrips } from "./useUptimeStrips";
import "./f05.css";

/**
 * Presentational 24-segment bar (oldest hour left → newest right) + overall %.
 *
 * Hover: ONE shadcn Tooltip per strip, not one per segment. A Radix Tooltip root per segment would mean 24 × rows
 * (hundreds of rows on a busy server) tooltip roots, each with its own state and listeners; instead the strip tracks
 * which segment the pointer is over and the single tooltip shows that hour's range (local time) and %. Each segment
 * also carries a native `title` as a fallback (touch long-press, tooltips disabled), which costs nothing.
 */
export function UptimeBar({ points, label }: { points: UptimePoint[]; label?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const overall = overallUptime(points);
  const overallTone = uptimeTone(overall);
  const active = hover !== null ? points[hover] : undefined;
  const describe = (p: UptimePoint) => `${hourRangeLabel(p.hour)} · ${p.okPct === null ? "no data" : formatUptimePct(p.okPct)}`;
  const aria = `${label ? `${label}: ` : ""}${overall === null ? "no uptime data" : `${formatUptimePct(overall)} up`} over the last ${points.length} hours`;

  return (
    <span className="f05-strip" data-tone={overallTone}>
      <Tooltip open={active !== undefined} onOpenChange={(open) => { if (!open) setHover(null); }}>
        <TooltipTrigger asChild>
          <span className="f05-bar" role="img" aria-label={aria} onPointerLeave={() => setHover(null)}>
            {points.map((p, i) => (
              <span key={p.hour} className="f05-seg" data-tone={uptimeTone(p.okPct)} title={describe(p)} onPointerEnter={() => setHover(i)} />
            ))}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>{active ? describe(active) : ""}</TooltipContent>
      </Tooltip>
      <span className="f05-pct mono" aria-hidden="true">{formatUptimePct(overall)}</span>
    </span>
  );
}

/**
 * Connected strip for one check. `serverId` defaults to the `[id]` segment of the current route (the server detail
 * page), so call sites that do not have the server id at hand (Configuration → Monitored components) stay one line.
 * No check → "–". Data is shared per server via useUptimeStrips, so one request serves every row.
 */
export function UptimeStrip({ checkId, serverId, label }: { checkId: string | null | undefined; serverId?: string; label?: string }) {
  const params = useParams();
  const routeId = typeof params?.id === "string" ? params.id : undefined;
  const sid = serverId ?? routeId;
  const { data } = useUptimeStrips(checkId ? sid : null);
  const fallback = useMemo(() => emptySeries(), []);
  if (!checkId) return <span className="f05-none muted">–</span>;
  return <UptimeBar points={data?.[checkId] ?? fallback} label={label} />;
}
