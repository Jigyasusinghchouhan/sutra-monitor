"use client";

import { useCallback, useEffect, useState } from "react";

/** Keeps the active tab in `?tab=` without useSearchParams (so static pages need no Suspense boundary). */
export function useTabParam<T extends string>(valid: readonly T[], fallback: T): [T, (t: T) => void] {
  const [tab, setTabState] = useState<T>(fallback);
  useEffect(() => {
    const read = () => {
      const t = new URLSearchParams(window.location.search).get("tab") as T | null;
      setTabState(t && valid.includes(t) ? t : fallback);
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setTab = useCallback((t: T) => {
    setTabState(t);
    const url = new URL(window.location.href);
    if (t === fallback) url.searchParams.delete("tab"); else url.searchParams.set("tab", t);
    window.history.replaceState(null, "", url.toString());
  }, [fallback]);
  return [tab, setTab];
}
