"use client";

import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { formatDownFor, tickPeriodFor, toEpochMs } from "@/lib/features/f03-downfor";
import { getClockNow, subscribeClock } from "./clock";
import "./f03.css";

const noop = () => {};
const serverNow = (): number | null => null; // SSR + hydration render the fallback; the live value appears right after

export type DownForProps = {
  /** Start of the outage (ISO string or Date). Null renders nothing (or `fallback`). */
  since: string | Date | null;
  /** Text before the duration. Default "Down for"; "" shows the bare duration. */
  prefix?: string;
  /** Quieter, smaller styling for tables and lists (same "2h 14m" duration). */
  compact?: boolean;
  className?: string;
  /** Rendered instead when `since` is null/invalid (default: nothing). */
  fallback?: ReactNode;
};

/** Live-ticking "Down for 2h 14m". All instances share one interval (see ./clock). */
export function DownFor({ since, prefix = "Down for", compact = false, className, fallback = null }: DownForProps) {
  const start = toEpochMs(since);
  const period = start === null ? 30000 : tickPeriodFor(getClockNow() - start);
  const subscribe = useCallback((cb: () => void) => (start === null ? noop : subscribeClock(cb, period)), [start, period]);
  const now = useSyncExternalStore<number | null>(subscribe, getClockNow, serverNow);

  if (start === null || now === null) return <>{fallback}</>;
  const classes = ["f03-downfor", compact ? "f03-downfor--compact" : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <span className={classes} title={`Since ${new Date(start).toLocaleString()}`}>
      {formatDownFor(now - start, prefix)}
    </span>
  );
}
