"use client";

import "./f04.css";
import type { SyntheticEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconClock } from "@/components/icons";
import { SNOOZE_MINUTES, type SnoozeMinutes } from "@/lib/features/f04-types";

const LABEL: Record<SnoozeMinutes, string> = { 15: "15 minutes", 60: "1 hour", 240: "4 hours", 1440: "24 hours" };

const stop = (e: SyntheticEvent) => { e.stopPropagation(); };

/**
 * "Snooze ▾" row action: 15m / 1h / 4h / 24h, plus Unsnooze while snoozed.
 * shadcn DropdownMenu (Radix): portalled and collision-aware (never clipped by a scrolling table), arrow keys,
 * Home / End and typeahead, Esc and outside click close, and focus returns to the trigger after a choice.
 * Non-modal so the page keeps scrolling while it is open.
 */
export function SnoozeMenu({ snoozed, disabled, onSelect }: { snoozed: boolean; disabled?: boolean; onSelect: (minutes: SnoozeMinutes | null) => void }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button type="button" variant="secondary" size="sm" className="f04-trigger" onClick={stop}>
          <IconClock className="icon-svg" /> {disabled ? "Saving…" : snoozed ? "Snoozed" : "Snooze"}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} aria-label="Snooze alerts" className="w-auto min-w-[180px]" onClick={stop}>
        <DropdownMenuLabel aria-hidden="true">Snooze alerts for</DropdownMenuLabel>
        {SNOOZE_MINUTES.map((m) => (
          <DropdownMenuItem key={m} onSelect={() => onSelect(m)}>{LABEL[m]}</DropdownMenuItem>
        ))}
        {snoozed && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="font-semibold text-primary focus:text-primary" onSelect={() => onSelect(null)}>Unsnooze</DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
