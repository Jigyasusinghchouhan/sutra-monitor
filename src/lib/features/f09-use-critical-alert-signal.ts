"use client";

// F09 — hooks for the critical alert signal.
//  - useSignalPresenter(): the flash + toast state (10 s), plus the chime when it fires.
//  - useCriticalAlertSignal(): watches GET /api/incidents through useLiveData (SSE live updates, polling fallback)
//    and fires the presenter for every NEW open critical incident.

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { SIGNAL_DURATION_MS, TEST_INCIDENT_ID, describeFresh, diffCriticalIncidents, type SignalIncident } from "./f09-alert-signal";
import {
  type AudioState, type DesktopPermission, getAlertSettings, playChime, readSeenIds, requestDesktopPermission,
  setAlertMuted, showDesktopNotification, testChime, unlockAudio, useAlertSettings, useAudioState,
  useAudioUnlockOnGesture, useDesktopPermission, writeSeenIds,
} from "./f09-alert-store";

export type ActiveSignal = { key: number; incidents: SignalIncident[]; test: boolean };

export type SignalPresenter = {
  /** The signal currently on screen (flash + toast), null when idle. Clears itself after 10 s. */
  active: ActiveSignal | null;
  dismiss: () => void;
  /** Shows the signal and plays the chime (unless muted). */
  show: (incidents: SignalIncident[], test?: boolean) => void;
  /** "Test" action — call from a click: unlocks audio, plays the chime (unless muted) and flashes a sample alert. */
  test: () => void;
  muted: boolean;
  setMuted: (muted: boolean) => void;
  audio: AudioState;
  /** True while sound is wanted but the browser still needs a user gesture ("Click to enable sound"). */
  needsGesture: boolean;
  /** Call from a click to unlock audio. */
  enableSound: () => void;
  /** Notification.permission for this origin — a native OS/browser popup when a critical incident fires. */
  desktopPermission: DesktopPermission;
  /** Call from a click: requests permission, then (if granted) fires one confirmation notification. */
  enableDesktopNotifications: () => Promise<void>;
};

export type CriticalAlertSignalState = SignalPresenter & {
  /** Last load error (the signal keeps working on the previous data). */
  error: string | null;
  /** Live transport in use: "live" (SSE), "polling" or "connecting". */
  mode: "live" | "polling" | "connecting";
};

let signalSeq = 0;

const TEST_INCIDENT: SignalIncident = {
  id: TEST_INCIDENT_ID,
  title: "Test alert — this is how a new critical incident is signalled",
  status: "open",
  severity: "critical",
  serverName: null,
};

export function useSignalPresenter(): SignalPresenter {
  const [active, setActive] = useState<ActiveSignal | null>(null);
  const { muted } = useAlertSettings();
  const audio = useAudioState();
  const desktopPermission = useDesktopPermission();
  useAudioUnlockOnGesture();

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setActive(null), SIGNAL_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [active]);

  const show = useCallback((incidents: SignalIncident[], test = false) => {
    if (incidents.length === 0) return;
    if (!getAlertSettings().muted) { if (test) testChime(); else playChime(); }
    const info = describeFresh(incidents);
    if (info) {
      showDesktopNotification(
        info.more > 0 ? `${info.title} (+${info.more} more)` : info.title,
        info.detail || "Critical incident — click to open",
        { href: info.href, tag: test ? "f09-test" : `f09-${incidents[0]?.id ?? "incident"}` },
      );
    }
    setActive({ key: ++signalSeq, incidents, test });
  }, []);

  const test = useCallback(() => {
    unlockAudio(); // the Test click is a user gesture — use it
    show([TEST_INCIDENT], true);
  }, [show]);

  const dismiss = useCallback(() => setActive(null), []);
  const enableSound = useCallback(() => unlockAudio(), []);
  const enableDesktopNotifications = useCallback(async () => {
    const result = await requestDesktopPermission(); // the click is the required user gesture
    if (result === "granted") showDesktopNotification("Desktop notifications enabled", "You'll get one of these when a critical incident opens.", { href: "/incidents", tag: "f09-test-desktop" });
  }, []);

  return {
    active, dismiss, show, test, muted, setMuted: setAlertMuted, audio, needsGesture: audio === "locked" && !muted, enableSound,
    desktopPermission, enableDesktopNotifications,
  };
}

/**
 * Watches incidents and signals every NEW open critical one (chime + red border flash + 10 s toast).
 * The first load in a tab session marks everything already listed as seen without alerting; seen ids live in
 * sessionStorage, so navigating between pages (or several mounted instances) never re-alerts the same incident.
 */
export function useCriticalAlertSignal(): CriticalAlertSignalState {
  const presenter = useSignalPresenter();
  const { show } = presenter;
  const { data, error, mode } = useLiveData(api.incidents, "f09-alert-signal");

  useEffect(() => {
    if (!data) return;
    const { fresh, seen } = diffCriticalIncidents(data, readSeenIds());
    writeSeenIds(seen);
    if (fresh.length > 0) show(fresh);
  }, [data, show]);

  return { ...presenter, error, mode };
}
