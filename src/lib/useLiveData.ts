"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLiveUpdates, type LiveMode } from "./useLiveUpdates";

export type LiveData<T> = { data: T | null; error: string | null; loading: boolean; refreshing: boolean; lastUpdated: Date | null; mode: LiveMode; reload: () => Promise<void> };

/**
 * Loads data once, then again on every live update (SSE, or polling fallback). A failed refresh keeps the
 * data already on screen and only reports `error`; `data` is null until the first success.
 * `key` re-runs the initial load when the thing being viewed changes (e.g. a server id).
 */
export function useLiveData<T>(loader: () => Promise<T>, key: string = "", live = true): LiveData<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const seq = useRef(0);
  const alive = useRef(true);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    setRefreshing(true);
    try {
      const next = await loaderRef.current();
      if (!alive.current || mine !== seq.current) return;
      setData(next); setError(null); setLastUpdated(new Date());
    } catch (e) {
      if (alive.current && mine === seq.current) setError(e instanceof Error ? e.message : "Unable to load data.");
    } finally {
      if (alive.current && mine === seq.current) { setLoading(false); setRefreshing(false); }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    setData(null); setLoading(true); setError(null);
    void reload();
    return () => { alive.current = false; };
  }, [key, reload]);

  const mode = useLiveUpdates(() => { if (live) void reload(); });
  return { data, error, loading, refreshing, lastUpdated, mode, reload };
}
