/**
 * F12 — dark mode: pure theme logic shared by the inline no-flash script, the client store and the tests.
 * Nothing in this module touches the DOM at import time, so it is safe to import from Server Components
 * and from node-environment vitest.
 */

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

/** localStorage key holding the user's ThemePreference. */
export const THEME_STORAGE_KEY = "Sutra.theme";
export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];
export const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

/**
 * Route-level theme policy (applies regardless of the stored preference):
 * - the TV wall display (/tv, built by F08) is always light (the NOC wall uses the light palette);
 * - the pre-auth / public pages (/login, /change-password, /status) are hand-painted light designs with
 *   hard-coded light colours (bg-white, text-ink-*, #fff cards), so they stay light instead of rendering
 *   dark tokens underneath light-only markup.
 */
const LIGHT_ROUTE = /^\/(?:login|change-password|status|tv)(?:\/|$)/;

/** Any stored value that is not a known preference (null, garbage, old formats) means "system". */
export function parseThemePreference(raw: unknown): ThemePreference {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

/** The theme to paint for a stored preference, given whether the OS currently prefers dark. */
export function resolveTheme(stored: unknown, systemPrefersDark: boolean): ResolvedTheme {
  const pref = parseThemePreference(stored);
  if (pref === "system") return systemPrefersDark ? "dark" : "light";
  return pref;
}

/** The theme a route forces, or null when the route follows the user's preference. */
export function routeTheme(pathname: string | null | undefined): ResolvedTheme | null {
  if (!pathname) return null;
  if (LIGHT_ROUTE.test(pathname)) return "light";
  return null;
}

/** Final decision: forced (forceTheme) > route policy > stored preference / OS. */
export function effectiveTheme(opts: { forced?: ResolvedTheme | null; pathname?: string | null; stored: unknown; systemPrefersDark: boolean }): ResolvedTheme {
  return opts.forced ?? routeTheme(opts.pathname) ?? resolveTheme(opts.stored, opts.systemPrefersDark);
}

/** Minimal shape of document.documentElement that we touch (keeps this testable without a DOM). */
export type ThemeRoot = {
  classList: { toggle(token: string, force?: boolean): boolean };
  style: { colorScheme: string };
};

/** Paint a resolved theme: the `.dark` class (tokens in globals.css) + `color-scheme` (native controls, scrollbars). */
export function applyResolvedTheme(root: ThemeRoot, theme: ResolvedTheme): void {
  root.classList.toggle("dark", theme === "dark");
  root.style.colorScheme = theme;
}

/**
 * Blocking inline script for the root layout <head>: runs during HTML parsing, before first paint, and
 * mirrors effectiveTheme() + applyResolvedTheme() in ES5 so it works before any bundle has loaded.
 * Every failure (storage blocked, no matchMedia) falls back silently to the light server render.
 */
export const THEME_INIT_SCRIPT =
  `(function(){try{` +
  `var d=document.documentElement,p=location.pathname,t=null;` +
  `if(/${LIGHT_ROUTE.source}/.test(p))t="light";` +
  `if(!t){var s=null;try{s=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})}catch(e){}` +
  `if(s!=="light"&&s!=="dark"){s=(window.matchMedia&&window.matchMedia(${JSON.stringify(DARK_MEDIA_QUERY)}).matches)?"dark":"light"}` +
  `t=s}` +
  `d.classList.toggle("dark",t==="dark");d.style.colorScheme=t;` +
  `var den="compact";try{den=localStorage.getItem("Sutra_density")||"compact"}catch(e){}` +
  `d.setAttribute("data-density",den)` +
  `}catch(e){}})()`;
