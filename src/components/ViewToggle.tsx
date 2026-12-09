"use client";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { IconGrid, IconRows } from "./icons";

/** Cards / table switch — shadcn single-select <ToggleGroup> (arrow-key roving focus). */
export function ViewToggle({ value, onChange }: { value: "cards" | "table"; onChange: (v: "cards" | "table") => void }) {
  return (
    <ToggleGroup type="single" variant="Sutra" className="view-toggle" aria-label="Layout" value={value} onValueChange={(v) => { if (v) onChange(v as "cards" | "table"); }}>
      <ToggleGroupItem value="cards" title="Card grid"><IconGrid className="icon-svg" /><span>Cards</span></ToggleGroupItem>
      <ToggleGroupItem value="table" title="Dense table"><IconRows className="icon-svg" /><span>Table</span></ToggleGroupItem>
    </ToggleGroup>
  );
}
