import { useSyncExternalStore } from "react";
import {
  applyResolvedTheme, DARK_MEDIA_QUERY, effectiveTheme, parseThemePreference, THEME_STORAGE_KEY,
  type ResolvedTheme, type ThemePreference,
} from "@/lib/features/f12-theme";

/*
 * Tiny client-side theme store (no next-themes). One module-level state shared by every ThemeToggle and the
 * root-layout ThemeScript; React subscribes through useSyncExternalStore.
 */

const listeners = new Set<() => void>();
let forced: ResolvedTheme | null = null;
let currentPath: string | null = null;

function emit() { for (const l of listeners) l(); }

export function readThemePreference(): ThemePreference {
  try { return parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY)); } catch { return "system"; }
}

function systemPrefersDark(): boolean {
  try { return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(DARK_MEDIA_QUERY).matches; } catch { return false; }
}

/** Re-evaluate and paint the theme on <html>. Safe to call any time on the client; a no-op on the server. */
export function applyTheme(): ResolvedTheme | null {
  if (typeof document === "undefined") return null;
  const theme = effectiveTheme({ forced, pathname: currentPath ?? window.location.pathname, stored: readThemePreference(), systemPrefersDark: systemPrefersDark() });
  applyResolvedTheme(document.documentElement, theme);
  return theme;
}

/** Called by ThemeScript on every navigation so route policy (/tv dark, auth pages light) follows soft navigations. */
export function setThemePath(pathname: string | null) {
  currentPath = pathname;
  applyTheme();
}

export function setThemePreference(pref: ThemePreference) {
  try { window.localStorage.setItem(THEME_STORAGE_KEY, pref); } catch { /* storage blocked: still apply for this page */ }
  applyTheme();
  emit();
}

/**
 * Force a theme regardless of preference and route (e.g. a kiosk/TV view that wants dark).
 * Returns a restore function; pass null to clear. /tv is already dark through the route policy, so F08 does
 * not need to call this.
 */
export function forceTheme(theme: ResolvedTheme | null): () => void {
  const previous = forced;
  forced = theme;
  applyTheme();
  emit();
  return () => { forced = previous; applyTheme(); emit(); };
}

/** Subscribe to preference changes from this tab (toggle), other tabs (storage event) and the OS (matchMedia). */
export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Wire the global listeners once (ThemeScript calls this in an effect). Returns the cleanup. */
export function startThemeSync(): () => void {
  const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === THEME_STORAGE_KEY) { applyTheme(); emit(); } };
  window.addEventListener("storage", onStorage);
  let mq: MediaQueryList | null = null;
  const onScheme = () => { applyTheme(); emit(); };
  try { mq = window.matchMedia(DARK_MEDIA_QUERY); mq.addEventListener("change", onScheme); } catch { mq = null; }
  return () => {
    window.removeEventListener("storage", onStorage);
    if (mq) mq.removeEventListener("change", onScheme);
  };
}

/** The stored preference ("system" during SSR / hydration, then the real value). */
export function useThemePreference(): ThemePreference {
  return useSyncExternalStore<ThemePreference>(subscribeTheme, readThemePreference, () => "system");
}
