"use client";

import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ThemePreference } from "@/lib/features/f12-theme";
import { setThemePreference, useThemePreference } from "./theme-store";
import "./f12.css";

const OPTIONS: Array<{ value: ThemePreference; label: string; title: string; Icon: typeof SunIcon }> = [
  { value: "system", label: "System", title: "Follow the system theme", Icon: MonitorIcon },
  { value: "light", label: "Light", title: "Light theme", Icon: SunIcon },
  { value: "dark", label: "Dark", title: "Dark theme", Icon: MoonIcon },
];

/**
 * System / Light / Dark switch (shadcn single-select ToggleGroup, arrow-key roving focus).
 * Compact (icons only) by default for the Topbar; `showLabels` for the Profile page.
 */
export function ThemeToggle({ showLabels = false }: { showLabels?: boolean }) {
  const pref = useThemePreference();
  const group = (
    <ToggleGroup
      type="single"
      variant="Sutra"
      className={showLabels ? "f12-theme-toggle" : "f12-theme-toggle f12-theme-toggle-compact"}
      aria-label="Colour theme"
      value={pref}
      onValueChange={(v) => { if (v) setThemePreference(v as ThemePreference); }}
    >
      {OPTIONS.map(({ value, label, title, Icon }) => (
        <ToggleGroupItem key={value} value={value} title={title} aria-label={showLabels ? undefined : label}>
          <Icon aria-hidden="true" className="f12-theme-icon" />
          {showLabels && <span>{label}</span>}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
  if (showLabels) return group;
  // Phones: the three-segment switch crowded the Topbar breadcrumb, so a single 40px button cycles
  // System → Light → Dark instead (CSS shows exactly one of the two).
  const current = OPTIONS.find((o) => o.value === pref) ?? OPTIONS[0];
  const next = OPTIONS[(OPTIONS.indexOf(current) + 1) % OPTIONS.length];
  const CurrentIcon = current.Icon;
  return (
    <>
      {group}
      <button type="button" className="f12-theme-cycle" onClick={() => setThemePreference(next.value)}
        aria-label={`Colour theme: ${current.label}. Switch to ${next.label}`} title={`Theme: ${current.label} (tap for ${next.label})`}>
        <CurrentIcon aria-hidden="true" className="f12-theme-icon" />
      </button>
    </>
  );
}
