"use client";

import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { formatDownFor, formatUpFor, tickPeriodFor, toEpochMs } from "@/lib/features/f03-downfor";
import { getClockNow, subscribeClock } from "@/components/features/f03-downfor/clock";

const noop = () => {};
const serverNow = (): number | null => null;

export type StreakDurationProps = {
  status: "ok" | "fail" | "unknown";
  since: string | Date | null | undefined;
  compact?: boolean;
  className?: string;
  fallback?: ReactNode;
};

/**
 * Uptime Kuma style live duration tracker ("Up for 14d 6h" / "Down for 2h 15m").
 * Uses a single shared RAF/timer subscription so 40+ cards render with zero performance overhead.
 */
export function StreakDuration({
  status,
  since,
  compact = false,
  className,
  fallback = null,
}: StreakDurationProps) {
  const start = toEpochMs(since);
  const period = start === null ? 30000 : tickPeriodFor(getClockNow() - start);
  const subscribe = useCallback((cb: () => void) => (start === null ? noop : subscribeClock(cb, period)), [start, period]);
  const now = useSyncExternalStore<number | null>(subscribe, getClockNow, serverNow);

  if (start === null || now === null || status === "unknown") return <>{fallback}</>;

  const isUp = status === "ok";
  const elapsed = Math.max(0, now - start);
  const text = isUp
    ? formatUpFor(elapsed, "Up for", { compact })
    : formatDownFor(elapsed, "Down for", { compact });

  const sinceDate = new Date(start);
  const formattedDate = sinceDate.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <span
      className={`uk-streak-badge ${isUp ? "uk-streak--up" : "uk-streak--down"} ${className ?? ""}`}
      title={`${isUp ? "Online" : "Offline"} continuously since ${formattedDate} (${sinceDate.toISOString()})`}
    >
      <span className="uk-streak-indicator-dot" />
      <span className="uk-streak-text">{text}</span>
    </span>
  );
}
