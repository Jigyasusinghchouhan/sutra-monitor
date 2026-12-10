"use client";

import { useEffect, useState } from "react";

/** "Updated 12s ago" freshness text; re-renders every 5s. */
export function UpdatedAgo({ at }: { at: Date | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, []);
  if (!at) return <span className="mono muted" style={{ fontSize: 11.5 }}>Loading…</span>;
  const s = Math.max(0, Math.round((now - at.getTime()) / 1000));
  const text = s < 5 ? "just now" : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
  return <span className="mono muted" style={{ fontSize: 11.5 }} title={at.toLocaleString()}>Updated {text}</span>;
}
