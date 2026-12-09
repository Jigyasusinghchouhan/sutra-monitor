"use client";

import { Switch } from "@/components/ui/switch";

/** On/off switch — shadcn <Switch> (Radix) drawn with the Sutra switch styling. Same props as before. */
export function ToggleSwitch({ checked, onChange, label, disabled, showText = true }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean; showText?: boolean }) {
  return (
    <Switch variant="Sutra" checked={checked} onCheckedChange={onChange} aria-label={label} title={label} disabled={disabled}>
      {showText && <span className="switch-text" aria-hidden="true">{checked ? "ON" : "OFF"}</span>}
    </Switch>
  );
}
