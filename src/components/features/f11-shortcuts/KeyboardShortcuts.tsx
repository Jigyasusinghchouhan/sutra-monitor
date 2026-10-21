"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { INITIAL_MATCHER_STATE, SHORTCUTS_EVENT, isTypingTarget, matchShortcut, type MatcherState } from "@/lib/features/f11-shortcuts";
import { focusPageSearch, isDialogOpen, triggerPageRefresh } from "./dom-actions";
import { ShortcutsDialog } from "./ShortcutsDialog";

/**
 * Global keyboard shortcuts for the dashboard shell (mounted once in src/app/(dashboard)/layout.tsx):
 * `g d/s/a/i/n/w/c/t` go to a page, `/` focus the page search, `r` refresh, `?` this help dialog.
 * Opens the dialog on the window CustomEvent "Sutra:shortcuts" too (CommandPalette entry).
 */
export function KeyboardShortcuts() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const stateRef = useRef<MatcherState>(INITIAL_MATCHER_STATE);

  useEffect(() => {
    function onShortcutsEvent() { setOpen(true); }
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      if (isTypingTarget(event.target as HTMLElement | null)) { stateRef.current = INITIAL_MATCHER_STATE; return; }
      // Let open dialogs (CommandPalette, modals, this help) own the keyboard — except `?`, which toggles help.
      const dialogOpen = isDialogOpen();
      const { state, action, consumed } = matchShortcut(stateRef.current, event, Date.now());
      if (dialogOpen && action?.type !== "help") { stateRef.current = INITIAL_MATCHER_STATE; return; }
      stateRef.current = state;
      if (consumed) event.preventDefault();
      if (!action) return;
      switch (action.type) {
        case "navigate": router.push(action.href); break;
        case "search": focusPageSearch(); break;
        case "refresh": if (!triggerPageRefresh()) router.refresh(); break;
        case "help": setOpen((current) => !current); break;
      }
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(SHORTCUTS_EVENT, onShortcutsEvent);
    window.addEventListener("Sutra:shortcuts", onShortcutsEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(SHORTCUTS_EVENT, onShortcutsEvent);
      window.removeEventListener("Sutra:shortcuts", onShortcutsEvent);
    };
  }, [router]);

  return <ShortcutsDialog open={open} onOpenChange={setOpen} />;
}
