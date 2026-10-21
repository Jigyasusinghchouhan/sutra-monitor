"use client";

import { useEffect, useLayoutEffect } from "react";
import { usePathname } from "next/navigation";
import { THEME_INIT_SCRIPT } from "@/lib/features/f12-theme";
import { setThemePath, startThemeSync } from "./theme-store";

/**
 * Mounted once in the root layout <head>.
 *
 * - Hard navigations: the inline <script> runs synchronously while the HTML is parsed, so `.dark` and
 *   `color-scheme` are on <html> before first paint (no flash). Pattern from
 *   node_modules/next/dist/docs/01-app/02-guides/preventing-flash-before-hydration.md: the script is
 *   `text/javascript` in the server HTML and `text/plain` on the client (React does not execute or warn
 *   about it), with suppressHydrationWarning absorbing the type mismatch.
 * - After hydration: useLayoutEffect re-applies before paint (dev Strict Mode remounts reset <html>
 *   attributes) and on every soft navigation (route policy: /tv dark, auth pages light); the effect wires
 *   the live OS prefers-color-scheme and cross-tab storage listeners.
 *
 * CSP: next.config.ts sends `script-src 'self' 'unsafe-inline'`, so this inline script is allowed as-is.
 */
export function ThemeScript() {
  const pathname = usePathname();
  useLayoutEffect(() => { setThemePath(pathname); }, [pathname]);
  useEffect(() => startThemeSync(), []);
  return (
    <script
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }}
    />
  );
}
