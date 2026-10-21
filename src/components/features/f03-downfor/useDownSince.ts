"use client";

import { useCallback, useSyncExternalStore } from "react";

// F03: one cached GET /api/servers/{id}/down-since per server (and one GET /api/websites/down-since for the Websites
// page), shared by every row that needs it (no N fetches for N rows). Entries are keyed by URL. Refreshed every 30 s
// while anything is subscribed, and on demand (throttled) when a row turns failing.

type Entry = { data: Record<string, string> | null; fetchedAt: number; inflight: boolean; failures: number; retryAt: number; listeners: Set<() => void>; timer: ReturnType<typeof setInterval> | null };

const REFRESH_MS = 30_000;
const MIN_GAP_MS = 5_000;
const MAX_BACKOFF_MS = 300_000;
const entries = new Map<string, Entry>();

const WEBSITES_URL = "/api/websites/down-since";
const serverUrl = (serverId: string) => `/api/servers/${encodeURIComponent(serverId)}/down-since`;

function entryFor(url: string): Entry {
  let e = entries.get(url);
  if (!e) { e = { data: null, fetchedAt: 0, inflight: false, failures: 0, retryAt: 0, listeners: new Set(), timer: null }; entries.set(url, e); }
  return e;
}

async function load(url: string): Promise<void> {
  const e = entryFor(url);
  if (e.inflight || Date.now() < e.retryAt) return;
  e.inflight = true;
  let ok = false;
  try {
    const res = await fetch(url, { cache: "no-store" });
    const body = (await res.json().catch(() => null)) as { success?: boolean; data?: unknown } | null;
    if (res.ok && body?.success && body.data && typeof body.data === "object") {
      e.data = body.data as Record<string, string>;
      ok = true;
      e.listeners.forEach((l) => l());
    }
  } catch {
    // keep what is on screen; the next refresh retries
  } finally {
    e.inflight = false;
    e.fetchedAt = Date.now();
    // A failing/timing-out endpoint must not be hammered by the 5 s on-demand path: back off exponentially.
    e.failures = ok ? 0 : e.failures + 1;
    e.retryAt = ok ? 0 : Date.now() + Math.min(MAX_BACKOFF_MS, REFRESH_MS * 2 ** (e.failures - 1));
  }
}

function refreshUrl(url: string): void {
  if (Date.now() - entryFor(url).fetchedAt >= MIN_GAP_MS) void load(url);
}

/** Ask for fresh data (e.g. a row just turned failing). Throttled to one request per 5 s per server. */
export function refreshDownSince(serverId: string): void {
  refreshUrl(serverUrl(serverId));
}

/** Same as refreshDownSince, for the Websites page's map. */
export function refreshWebsiteDownSince(): void {
  refreshUrl(WEBSITES_URL);
}

function subscribe(url: string, listener: () => void): () => void {
  const e = entryFor(url);
  e.listeners.add(listener);
  if (e.timer === null) e.timer = setInterval(() => void load(url), REFRESH_MS);
  refreshUrl(url);
  return () => {
    e.listeners.delete(listener);
    if (e.listeners.size === 0 && e.timer !== null) { clearInterval(e.timer); e.timer = null; }
  };
}

const serverSnapshot = (): Record<string, string> | null => null;

/** `{ [checkId]: iso }` for the server's currently failing checks; null until the first load (or for a null id). */
export function useDownSince(serverId: string | null | undefined): Record<string, string> | null {
  return useDownSinceUrl(serverId ? serverUrl(serverId) : null);
}

/** `{ [checkId]: iso }` for the currently failing serverless website/SSL checks; null until the first load. */
export function useWebsiteDownSince(): Record<string, string> | null {
  return useDownSinceUrl(WEBSITES_URL);
}

function useDownSinceUrl(url: string | null): Record<string, string> | null {
  const sub = useCallback((cb: () => void) => (url ? subscribe(url, cb) : () => {}), [url]);
  const snap = useCallback(() => (url ? entries.get(url)?.data ?? null : null), [url]);
  return useSyncExternalStore(sub, snap, serverSnapshot);
}
