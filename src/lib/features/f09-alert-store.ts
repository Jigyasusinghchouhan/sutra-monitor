"use client";

// F09 — browser-side state for the critical alert signal: persisted settings (localStorage), the seen-incident
// ids (sessionStorage), and the WebAudio chime with its autoplay unlock. Every storage access is try/catch'd:
// private windows / blocked storage fall back to in-memory values.

import { useEffect, useSyncExternalStore } from "react";
import { DASHBOARD_STORAGE_KEY, MUTED_STORAGE_KEY, SEEN_STORAGE_KEY, parseSeen } from "./f09-alert-signal";

/* ------------------------------------------------------------------ settings (localStorage) */

export type AlertSettings = { muted: boolean; dashboard: boolean };
const DEFAULT_SETTINGS: AlertSettings = { muted: false, dashboard: false };

let settingsCache: AlertSettings | null = null;
const settingsListeners = new Set<() => void>();

function lsGet(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function lsSet(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* storage blocked: keep the in-memory value */ }
}

export function getAlertSettings(): AlertSettings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  if (!settingsCache) settingsCache = { muted: lsGet(MUTED_STORAGE_KEY) === "1", dashboard: lsGet(DASHBOARD_STORAGE_KEY) === "1" };
  return settingsCache;
}

function emitSettings() { settingsListeners.forEach((l) => l()); }

function onStorage(e: StorageEvent) {
  if (e.key === null || e.key === MUTED_STORAGE_KEY || e.key === DASHBOARD_STORAGE_KEY) { settingsCache = null; emitSettings(); }
}

function subscribeSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  if (settingsListeners.size === 1) window.addEventListener("storage", onStorage);
  return () => {
    settingsListeners.delete(listener);
    if (settingsListeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

export function setAlertMuted(muted: boolean): void {
  settingsCache = { ...getAlertSettings(), muted };
  lsSet(MUTED_STORAGE_KEY, muted ? "1" : "0");
  emitSettings();
}

export function setAlertOnDashboard(dashboard: boolean): void {
  settingsCache = { ...getAlertSettings(), dashboard };
  lsSet(DASHBOARD_STORAGE_KEY, dashboard ? "1" : "0");
  emitSettings();
}

/** Live view of the persisted settings (SSR / first hydration render: defaults — muted off, dashboard off). */
export function useAlertSettings(): AlertSettings {
  return useSyncExternalStore(subscribeSettings, getAlertSettings, () => DEFAULT_SETTINGS);
}

/* ------------------------------------------------------------------ seen incident ids (sessionStorage) */

let memorySeen: string[] | null = null;

/** null = nothing remembered yet in this tab session (→ first load: mark everything seen, no alert). */
export function readSeenIds(): string[] | null {
  try {
    const raw = window.sessionStorage.getItem(SEEN_STORAGE_KEY);
    if (raw !== null) return parseSeen(raw);
  } catch { /* storage blocked: fall through to memory */ }
  return memorySeen;
}

export function writeSeenIds(ids: string[]): void {
  memorySeen = ids;
  try { window.sessionStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(ids)); } catch { /* memory copy is enough */ }
}

/* ------------------------------------------------------------------ audio (WebAudio, autoplay unlock) */

/** pending = not known yet (server render); locked = needs a user gesture; ready = can play; unsupported = no WebAudio. */
export type AudioState = "pending" | "locked" | "ready" | "unsupported";

let audioCtx: AudioContext | null = null;
let audioState: AudioState | null = null;
const audioListeners = new Set<() => void>();

function audioCtor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function setAudioState(next: AudioState) {
  if (audioState !== next) { audioState = next; audioListeners.forEach((l) => l()); }
}

export function getAudioState(): AudioState {
  if (audioState === null) audioState = audioCtor() ? "locked" : "unsupported";
  return audioState;
}

function subscribeAudio(listener: () => void): () => void {
  audioListeners.add(listener);
  return () => { audioListeners.delete(listener); };
}

export function useAudioState(): AudioState {
  return useSyncExternalStore(subscribeAudio, getAudioState, () => "pending" as AudioState);
}

function createAudioContext(Ctor: typeof AudioContext): AudioContext {
  const created = new Ctor();
  created.onstatechange = () => setAudioState(created.state === "running" ? "ready" : "locked");
  audioCtx = created;
  return created;
}

/** Creates / resumes the shared AudioContext. Call it from a user gesture (click, key press). */
export function unlockAudio(): void {
  const Ctor = audioCtor();
  if (!Ctor) { setAudioState("unsupported"); return; }
  try {
    const ctx: AudioContext = audioCtx ?? createAudioContext(Ctor);
    if (ctx.state === "running") { setAudioState("ready"); return; }
    void ctx.resume().then(() => { if (ctx.state === "running") setAudioState("ready"); }).catch(() => { /* still locked */ });
  } catch {
    setAudioState("unsupported");
  }
}

let gestureInstalls = 0;
const GESTURE_EVENTS = ["pointerdown", "keydown", "touchend"] as const;
// Listeners stay while any signal is mounted (cheap once running) so a context the browser suspends again
// (e.g. iOS after a call) is resumed by the next interaction.
function onGesture() {
  if (getAudioState() !== "ready") unlockAudio();
}
function removeGestureListeners() { for (const ev of GESTURE_EVENTS) window.removeEventListener(ev, onGesture, true); }

/**
 * While mounted, the first user gesture anywhere on the page unlocks audio. If the page already had a user
 * interaction (e.g. the user navigated here by clicking), audio is unlocked right away.
 */
export function useAudioUnlockOnGesture(): void {
  useEffect(() => {
    if (getAudioState() === "unsupported") return;
    const activation = (navigator as { userActivation?: { hasBeenActive?: boolean } }).userActivation;
    if (activation?.hasBeenActive && getAudioState() === "locked") unlockAudio();
    gestureInstalls++;
    if (gestureInstalls === 1) for (const ev of GESTURE_EVENTS) window.addEventListener(ev, onGesture, true);
    return () => {
      gestureInstalls--;
      if (gestureInstalls === 0) removeGestureListeners();
    };
  }, []);
}

/** Emergency siren: a loud rising-and-falling wail (~5 s) from oscillators, no audio file. Built to be heard across a NOC room. */
const SIREN_SECONDS = 5;
const SIREN_SWEEP_SECONDS = 1.25;   // one up-and-down wail
const SIREN_LOW_HZ = 600;
const SIREN_HIGH_HZ = 1500;
function scheduleChime(ctx: AudioContext): void {
  const t0 = ctx.currentTime + 0.01;
  const end = t0 + SIREN_SECONDS;
  // A limiter keeps the full-volume siren from clipping into harsh distortion on small speakers.
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.setValueAtTime(-10, t0);
  limiter.ratio.setValueAtTime(20, t0);
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.0001, t0);
  master.gain.exponentialRampToValueAtTime(1, t0 + 0.05);              // instant, full volume
  master.gain.setValueAtTime(1, end - 0.15);
  master.gain.exponentialRampToValueAtTime(0.0001, end);
  master.connect(limiter);
  limiter.connect(ctx.destination);
  // Two layered oscillators: a bright sawtooth wail plus a square wave an octave below for body.
  for (const [type, mult, level] of [["sawtooth", 1, 0.9], ["square", 0.5, 0.35]] as const) {
    const osc = ctx.createOscillator();
    const lvl = ctx.createGain();
    osc.type = type;
    lvl.gain.setValueAtTime(level, t0);
    osc.frequency.setValueAtTime(SIREN_LOW_HZ * mult, t0);
    for (let t = t0; t < end; t += SIREN_SWEEP_SECONDS) {
      osc.frequency.linearRampToValueAtTime(SIREN_HIGH_HZ * mult, t + SIREN_SWEEP_SECONDS / 2);
      osc.frequency.linearRampToValueAtTime(SIREN_LOW_HZ * mult, t + SIREN_SWEEP_SECONDS);
    }
    osc.connect(lvl);
    lvl.connect(master);
    osc.start(t0);
    osc.stop(end + 0.05);
  }
  window.setTimeout(() => { try { master.disconnect(); limiter.disconnect(); } catch { /* already gone */ } }, (SIREN_SECONDS + 0.5) * 1_000);
}

/** Plays the siren if audio is already unlocked. Never queues a late siren. Returns whether it played. */
export function playChime(): boolean {
  const ctx = audioCtx;
  if (!ctx || ctx.state !== "running") return false;
  try { scheduleChime(ctx); return true; } catch { return false; }
}

/** For the "Test" button (a user gesture): unlock, then play — or play as soon as resume() lands (≤1.5 s). */
export function testChime(): void {
  unlockAudio();
  const ctx = audioCtx;
  if (!ctx) return;
  if (ctx.state === "running") { playChime(); return; }
  const asked = Date.now();
  void ctx.resume().then(() => { if (ctx.state === "running" && Date.now() - asked < 1_500) playChime(); }).catch(() => { /* blocked */ });
}

/* ------------------------------------------------------------------ desktop/OS notifications (Notification API) */
// A plain Web Notification — not the Push API, so it only fires while this tab is open somewhere (can be
// backgrounded / a different tab / a different app, but not after the browser itself is fully closed).
// There is no "page me even with the browser closed" here; that already exists server-side via F14's
// personal email/Teams alert subscriptions (Profile → My alerts), which keep working regardless of this.

/** Mirrors the browser's own Notification.permission; "unsupported" when the API doesn't exist at all (SSR, old browsers, some iOS contexts). */
export type DesktopPermission = "unsupported" | "default" | "denied" | "granted";

function notificationCtor(): typeof Notification | null {
  if (typeof window === "undefined" || !("Notification" in window)) return null;
  return window.Notification;
}

const desktopListeners = new Set<() => void>();
function emitDesktop() { desktopListeners.forEach((l) => l()); }

export function getDesktopPermission(): DesktopPermission {
  const Ctor = notificationCtor();
  return Ctor ? (Ctor.permission as DesktopPermission) : "unsupported";
}

// Notification.permission has no native change event. A user who flips it in the browser's own site-settings
// UI won't update us live, but the next time this tab regains focus is the next realistic chance to notice.
function onVisible() { emitDesktop(); }
function subscribeDesktop(listener: () => void): () => void {
  desktopListeners.add(listener);
  if (desktopListeners.size === 1) { window.addEventListener("focus", onVisible); document.addEventListener("visibilitychange", onVisible); }
  return () => {
    desktopListeners.delete(listener);
    if (desktopListeners.size === 0) { window.removeEventListener("focus", onVisible); document.removeEventListener("visibilitychange", onVisible); }
  };
}

/** Live view of Notification.permission (SSR / first hydration render: "unsupported", corrected on mount). */
export function useDesktopPermission(): DesktopPermission {
  return useSyncExternalStore(subscribeDesktop, getDesktopPermission, () => "unsupported" as DesktopPermission);
}

/** Call from a user gesture (click) — most browsers refuse to prompt otherwise. Never throws. */
export async function requestDesktopPermission(): Promise<DesktopPermission> {
  const Ctor = notificationCtor();
  if (!Ctor) return "unsupported";
  try {
    const result = await Ctor.requestPermission();
    emitDesktop();
    return result as DesktopPermission;
  } catch {
    return getDesktopPermission();
  }
}

/**
 * Shows a native OS/browser notification if permission is granted; a no-op otherwise (never throws — some
 * browsers, notably iOS Safari outside a Service Worker, throw constructing `Notification` directly).
 * `tag` de-duplicates: re-firing the same tag replaces the previous notification instead of stacking.
 */
export function showDesktopNotification(title: string, body: string, opts: { href: string; tag: string }): void {
  const Ctor = notificationCtor();
  if (!Ctor || Ctor.permission !== "granted") return;
  try {
    const n = new Ctor(title, { body, tag: opts.tag, icon: "/icon.png", requireInteraction: true });
    n.onclick = () => {
      window.focus();
      if (`${location.pathname}${location.search}` !== opts.href) location.assign(opts.href);
      n.close();
    };
  } catch { /* unsupported in this context — the in-page chime/flash/toast still cover it */ }
}
