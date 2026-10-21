"use client";

import { IconRefreshCw } from "./icons";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { LiveMode } from "@/lib/useLiveUpdates";

/** LIVE chip (pulses while the stream is connected) + last-updated + quiet manual refresh, for pages driven by useLiveData. */
export function LiveIndicator({ mode, lastUpdated, error, refreshing, onRefresh }: { mode: LiveMode; lastUpdated: Date | null; error?: string | null; refreshing?: boolean; onRefresh?: () => void }) {
  const tone = error ? "critical" : mode === "live" ? "good" : "warning";
  const text = error ? "Offline" : mode === "live" ? "Live" : mode === "polling" ? "Polling" : "Connecting";
  return (
    <div className="live-indicator" role="status" aria-live="polite">
      <span className={`live-chip live-${tone}`} title={error ?? (mode === "polling" ? "Live stream unavailable; refreshing every few seconds" : undefined)}><span className="live-dot" />{text}</span>
      {lastUpdated && <span className="mono muted">Updated {lastUpdated.toLocaleTimeString()}</span>}
      {onRefresh && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" variant="unstyled" className="refresh-btn" onClick={onRefresh} disabled={refreshing} aria-label="Refresh now">
              <IconRefreshCw className="icon-svg" style={{ height: 13, width: 13, animation: refreshing ? "spin .8s linear infinite" : undefined }} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Refresh now</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}
