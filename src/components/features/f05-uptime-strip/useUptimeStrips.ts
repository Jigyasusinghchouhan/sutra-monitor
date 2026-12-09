"use client";

import { useCallback, useSyncExternalStore } from "react";
import { ApiError } from "@/lib/api-client";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type { UptimeStrips } from "@/lib/features/f05-uptime";

// One shared store per server id: every strip on the page (one per table row) subscribes to the SAME entry, so a
// server dashboard with hundreds of rows still makes one request per refresh. Refreshes every 5 minutes while
// anything is subscribed, and on the app's live-update signal — throttled, because rollups only move once the
// worker re-aggregates and the live signal can fire every few seconds.
const REFRESH_MS = 5 * 60_000;
const LIVE_MIN_GAP_MS = 60_000;

export type UptimeStripsState = { data: UptimeStrips | null; error: string | null; loading: boolean };

type Entry = {
  state: UptimeStripsState;
  subscribers: Set<() => void>;
  timer: number | undefined;
  inFlight: Promise<void> | null;
  lastFetch: number;
};

const EMPTY: UptimeStripsState = { data: null, error: null, loading: true };
const entries = new Map<string, Entry>();

function entryFor(serverId: string): Entry {
  let e = entries.get(serverId);
  if (!e) {
    e = { state: EMPTY, subscribers: new Set(), timer: undefined, inFlight: null, lastFetch: 0 };
    entries.set(serverId, e);
  }
  return e;
}

function setState(e: Entry, next: UptimeStripsState) {
  e.state = next;
  e.subscribers.forEach((fn) => fn());
}

async function load(serverId: string): Promise<UptimeStrips> {
  let response: Response;
  try {
    response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/uptime-strips?hours=24`, { cache: "no-store" });
  } catch {
    throw new ApiError("Could not reach the server. Check your connection.");
  }
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: unknown; message?: string | null } | null;
  if (!payload || payload.success === false || !response.ok) throw new ApiError(payload?.message ?? `Request failed (${response.status}).`, response.status);
  return (payload.data ?? {}) as UptimeStrips;
}

function refresh(serverId: string, minGapMs = 0): Promise<void> {
  const e = entryFor(serverId);
  if (e.inFlight) return e.inFlight;
  if (minGapMs > 0 && Date.now() - e.lastFetch < minGapMs) return Promise.resolve();
  e.lastFetch = Date.now();
  e.inFlight = load(serverId)
    .then((data) => setState(e, { data, error: null, loading: false }))
    // A failed refresh keeps the strips already on screen (same contract as useLiveData).
    .catch((err: unknown) => setState(e, { data: e.state.data, error: err instanceof Error ? err.message : "Unable to load uptime.", loading: false }))
    .finally(() => { e.inFlight = null; });
  return e.inFlight;
}

function subscribe(serverId: string, fn: () => void): () => void {
  const e = entryFor(serverId);
  e.subscribers.add(fn);
  if (e.subscribers.size === 1) {
    void refresh(serverId, LIVE_MIN_GAP_MS); // first subscriber: load (or reuse data under a minute old)
    e.timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(serverId); }, REFRESH_MS);
  }
  return () => {
    e.subscribers.delete(fn);
    if (e.subscribers.size === 0) { window.clearInterval(e.timer); e.timer = undefined; }
  };
}

/** 24h per-hour uptime of every check of `serverId` (null id = idle). Shared across all callers for the same server. */
export function useUptimeStrips(serverId: string | null | undefined): UptimeStripsState & { reload: () => Promise<void> } {
  const sub = useCallback((fn: () => void) => (serverId ? subscribe(serverId, fn) : () => {}), [serverId]);
  const snap = useCallback(() => (serverId ? entryFor(serverId).state : EMPTY), [serverId]);
  const state = useSyncExternalStore(sub, snap, () => EMPTY);
  const reload = useCallback(() => (serverId ? refresh(serverId) : Promise.resolve()), [serverId]);
  useLiveUpdates(() => { if (serverId) void refresh(serverId, LIVE_MIN_GAP_MS); });
  return { ...state, reload };
}
