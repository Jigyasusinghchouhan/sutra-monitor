"use client";

import { useLayoutEffect } from "react";
import type { ResolvedTheme } from "@/lib/features/f12-theme";
import { forceTheme } from "./theme-store";

/**
 * Optional: force a theme while mounted, e.g. `<ForceTheme theme="dark" />` in a kiosk view.
 * Not required for /tv — that route is already dark through the route policy in src/lib/features/f12-theme.ts.
 */
export function ForceTheme({ theme }: { theme: ResolvedTheme }) {
  useLayoutEffect(() => forceTheme(theme), [theme]);
  return null;
}
