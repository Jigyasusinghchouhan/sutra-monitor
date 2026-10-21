"use client";

import { IconRefreshCw } from "@/components/icons";
import { REFRESH_INTERVALS } from "@/lib/useAutoRefresh";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

const LABELS: Record<number, string> = {
  15_000: "15s",
  30_000: "30s",
  60_000: "60s",
  120_000: "2m",
  300_000: "5m",
};

export function RefreshControls({
  lastUpdated,
  lastError,
  refreshing,
  enabled,
  setEnabled,
  intervalMs,
  setIntervalMs,
  refresh,
}: {
  lastUpdated: Date | null;
  lastError: string | null;
  refreshing: boolean;
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  intervalMs: number;
  setIntervalMs: (v: number) => void;
  refresh: () => void;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <div style={{ textAlign: "right", fontSize: 11 }}>
        <div className="mono" style={{ color: lastError ? "var(--critical-text)" : "var(--text-faint)" }}>
          {lastError ? (
            <span title={lastError}>&#9888; Unable to fetch latest data</span>
          ) : lastUpdated ? (
            `Last updated: ${lastUpdated.toLocaleTimeString()}`
          ) : (
            "Loading…"
          )}
        </div>
        {lastError && lastUpdated && <div className="mono" style={{ color: "var(--text-faint)" }}>Last successful update: {lastUpdated.toLocaleTimeString()}</div>}
      </div>
      <NativeSelect
       
        style={{ width: 130, fontSize: 11.5 }}
        value={enabled ? intervalMs : "off"}
        onChange={(e) => {
          if (e.target.value === "off") { setEnabled(false); return; }
          setEnabled(true);
          setIntervalMs(Number(e.target.value));
        }}
        title="Auto refresh interval"
      >
        {REFRESH_INTERVALS.map((ms) => <NativeSelectOption key={ms} value={ms}>Auto: {LABELS[ms]}</NativeSelectOption>)}
        <NativeSelectOption value="off">Auto: Off</NativeSelectOption>
      </NativeSelect>
      <Button variant="secondary" size="sm" onClick={() => refresh()} disabled={refreshing} title="Refresh now">
        <IconRefreshCw className="icon-svg" style={{ height: 12, width: 12, animation: refreshing ? "spin 0.8s linear infinite" : undefined }} />
        {refreshing ? "Refreshing…" : "Refresh"}
      </Button>
    </div>
  );
}
