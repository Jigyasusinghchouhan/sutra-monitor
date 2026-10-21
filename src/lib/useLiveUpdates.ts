"use client";

import { useEffect, useRef, useState } from "react";
import { STREAM_URL } from "./api-client";

// One shared EventSource for the whole tab (browsers cap connections per origin), fanned out to every
// subscriber. If SSE is unavailable or errors, we fall back to polling every POLL_MS and retry SSE later.
const POLL_MS = 7_000;
const SAFETY_POLL_MS = 30_000;   // even with SSE, a slow poll guards against missed events
const RETRY_SSE_MS = 60_000;
const DEBOUNCE_MS = 500;
const EVENT_TYPES = [
  "server.health_changed", "agent.connected", "agent.disconnected", "service.failed", "service.recovered",
  "docker.failed", "docker.recovered", "incident.created", "incident.auto_resolved", "incident.resolved",
];

export type LiveMode = "live" | "polling" | "connecting";
type Listener = () => void;

const listeners = new Set<Listener>();
const modeListeners = new Set<(m: LiveMode) => void>();
let mode: LiveMode = "connecting";
let source: EventSource | null = null;
let pollTimer: number | undefined;
let retryTimer: number | undefined;
let safetyTimer: number | undefined;
let debounceTimer: number | undefined;

function setMode(next: LiveMode) { if (mode !== next) { mode = next; modeListeners.forEach((l) => l(next)); } }
function notify() {
  window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => listeners.forEach((l) => l()), DEBOUNCE_MS);
}
function startPolling() {
  setMode("polling");
  if (pollTimer === undefined) pollTimer = window.setInterval(() => { if (document.visibilityState === "visible") notify(); }, POLL_MS);
}
function stopPolling() { window.clearInterval(pollTimer); pollTimer = undefined; }
function connect() {
  if (typeof EventSource === "undefined") { startPolling(); return; }
  source?.close();
  const es = new EventSource(STREAM_URL);
  source = es;
  es.onopen = () => { stopPolling(); setMode("live"); };
  es.onmessage = () => notify();
  es.addEventListener("status", notify); // the backend sends every change as `event: status`
  for (const type of EVENT_TYPES) es.addEventListener(type, notify);
  es.onerror = () => {
    // EventSource reconnects by itself while CONNECTING (the server recycles the stream every few minutes);
    // poll in the meantime and stop as soon as onopen fires again. A CLOSED source is rebuilt later.
    startPolling();
    if (es.readyState === EventSource.CLOSED) {
      if (source === es) source = null;
      window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(() => { if (listeners.size > 0) connect(); }, RETRY_SSE_MS);
    }
  };
}
function start() {
  connect();
  safetyTimer = window.setInterval(() => { if (document.visibilityState === "visible") notify(); }, SAFETY_POLL_MS);
  document.addEventListener("visibilitychange", onVisible);
}
function onVisible() { if (document.visibilityState === "visible") notify(); }
function stop() {
  source?.close(); source = null;
  stopPolling();
  window.clearTimeout(retryTimer); window.clearInterval(safetyTimer); window.clearTimeout(debounceTimer);
  document.removeEventListener("visibilitychange", onVisible);
  setMode("connecting");
}

/** Calls `refetch` (debounced ~500 ms) whenever the backend pushes a change; polls every 7 s if SSE is down. */
export function useLiveUpdates(refetch: () => void | Promise<void>): LiveMode {
  const ref = useRef(refetch);
  ref.current = refetch;
  const [current, setCurrent] = useState<LiveMode>(mode);
  useEffect(() => {
    const listener = () => { void ref.current(); };
    const onMode = (m: LiveMode) => setCurrent(m);
    listeners.add(listener); modeListeners.add(onMode);
    if (listeners.size === 1) start();
    setCurrent(mode);
    return () => {
      listeners.delete(listener); modeListeners.delete(onMode);
      if (listeners.size === 0) stop();
    };
  }, []);
  return current;
}
