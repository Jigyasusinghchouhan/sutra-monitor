"use client";

import { sharedJson } from "@/lib/api-client";
import { useEffect, useState } from "react";
import type { SnoozeMinutes, SnoozeResponse } from "./f04-types";

/** F04 client helpers: who may snooze, the snooze/unsnooze calls, a ticking clock and the "14:30" formatter. */

// Snoozing needs checks:write, which only the admin role holds (src/lib/authz.ts ROLE_PERMISSIONS). The server
// enforces it; this only hides the menu from viewers. One /api/auth/me request per page load, shared by every row.
let rolePromise: Promise<string | null> | null = null;
function loadRole(): Promise<string | null> {
  if (!rolePromise) {
    rolePromise = sharedJson("/auth/me", 30_000)
      .then((r) => (r.ok ? (r.data as { admin?: { role?: string } } | null) : null))
      .then((p) => p?.admin?.role ?? null)
      .catch(() => { rolePromise = null; return null; });
  }
  return rolePromise;
}

export function useCanSnooze(): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadRole().then((role) => { if (alive) setCan(role === "admin"); });
    return () => { alive = false; };
  }, []);
  return can;
}

/** Current time, refreshed every 30 s so an expired snooze badge disappears on its own. null until mounted. */
export function useNow(intervalMs = 30_000): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, intervalMs);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [intervalMs]);
  return now;
}

/** POST (minutes) or DELETE (null) /api/checks/{id}/snooze; throws an Error with the server's message on failure. */
export async function setSnooze(checkId: string, minutes: SnoozeMinutes | null): Promise<SnoozeResponse> {
  const response = await fetch(`/api/checks/${encodeURIComponent(checkId)}/snooze`, minutes === null
    ? { method: "DELETE", cache: "no-store" }
    : { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ minutes }) });
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: SnoozeResponse; message?: string | null } | null;
  if (!response.ok || !payload?.success || !payload.data) throw new Error(payload?.message ?? `Could not ${minutes === null ? "unsnooze" : "snooze"} (${response.status}).`);
  return payload.data;
}

/** "14:30" today, "8 Oct, 14:30" on another day (viewer's locale and timezone). */
export function formatSnoozeUntil(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return new Date(now).toDateString() === d.toDateString() ? time : `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}
