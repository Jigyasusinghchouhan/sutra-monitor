"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const REFRESH_INTERVALS = [15_000, 30_000, 60_000, 120_000, 300_000] as const;
export const DEFAULT_REFRESH_MS = 15_000;
const STORAGE_KEY = "monitor:autoRefresh";

type StoredPrefs = { enabled: boolean; intervalMs: number };

function loadPrefs(): StoredPrefs {
  if (typeof window === "undefined") return { enabled: true, intervalMs: DEFAULT_REFRESH_MS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { enabled: true, intervalMs: DEFAULT_REFRESH_MS };
    const parsed = JSON.parse(raw) as Partial<StoredPrefs>;
    const intervalMs = REFRESH_INTERVALS.includes(parsed.intervalMs as never) ? (parsed.intervalMs as number) : DEFAULT_REFRESH_MS;
    return { enabled: parsed.enabled !== false, intervalMs };
  } catch {
    return { enabled: true, intervalMs: DEFAULT_REFRESH_MS };
  }
}

/**
 * One shared refresh cycle for a monitoring page: fetches once on mount, then every
 * `intervalMs` while the tab is visible and auto-refresh is on — never a full page reload,
 * never more than one timer, and never a second overlapping fetch while one is in flight.
 * On failure it keeps whatever data the page already rendered and just reports the error,
 * rather than clearing the screen.
 */
export function useAutoRefresh(fetcher: () => Promise<void>) {
  const initialPrefs = loadPrefs();
  const [enabled, setEnabledState] = useState(initialPrefs.enabled);
  const [intervalMs, setIntervalMsState] = useState(initialPrefs.intervalMs);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef(false);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const runFetch = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRefreshing(true);
    try {
      await fetcherRef.current();
      setLastUpdated(new Date());
      setLastError(null);
    } catch (error) {
      setLastError(error instanceof Error ? error.message : "Refresh failed");
    } finally {
      setRefreshing(false);
      inFlight.current = false;
    }
  }, []);

  // Initial load, once.
  useEffect(() => { void runFetch(); }, [runFetch]);

  // Exactly one timer for this page, paused while the tab is hidden, resumed (with an
  // immediate catch-up fetch) when it becomes visible again.
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void runFetch();
    }, intervalMs);
    function onVisibilityChange() {
      if (document.visibilityState === "visible") void runFetch();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled, intervalMs, runFetch]);

  const setEnabled = useCallback((value: boolean) => {
    setEnabledState(value);
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled: value, intervalMs })); } catch { /* ignore */ }
  }, [intervalMs]);

  const setIntervalMs = useCallback((value: number) => {
    setIntervalMsState(value);
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled, intervalMs: value })); } catch { /* ignore */ }
  }, [enabled]);

  return { lastUpdated, lastError, refreshing, enabled, setEnabled, intervalMs, setIntervalMs, refresh: runFetch };
}
