"use client";

import "./f04.css";
import { useState, type SyntheticEvent } from "react";
import { isSnoozed, type SnoozeMinutes, type WithSnooze } from "@/lib/features/f04-types";
import { setSnooze, useCanSnooze, useNow } from "@/lib/features/f04-snooze";
import { SnoozeMenu } from "./SnoozeMenu";
import { SnoozedBadge } from "./SnoozedBadge";

type Override = { base: string | null; until: string | null };

/**
 * One mount per row: the "Snoozed until 14:30" badge (everyone) + the Snooze menu (checks:write holders only).
 * `row` is the API row; its `snoozedUntil` (added by F04's read paths) is read structurally so callers can pass their
 * existing DTO unchanged. The menu shows on failing rows, and on any snoozed row (to unsnooze).
 * Optimistic: the chosen expiry shows at once and is kept until the refreshed row arrives (onChanged → reload).
 */
export function SnoozeRowAction({ checkId, failing, row, onChanged }: { checkId: string | null | undefined; failing: boolean; row: object; onChanged?: () => void }) {
  const canSnooze = useCanSnooze();
  const now = useNow();
  const fromServer = (row as WithSnooze).snoozedUntil ?? null;
  const [override, setOverride] = useState<Override | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The override wins only while the server row still shows the value it was based on.
  const until = override && override.base === fromServer ? override.until : fromServer;
  const snoozed = isSnoozed(until, now ?? undefined);
  const showMenu = canSnooze && !!checkId && (failing || snoozed);
  if (!snoozed && !showMenu && !error) return null;

  async function choose(minutes: SnoozeMinutes | null) {
    if (!checkId) return;
    const base = fromServer;
    setError(null); setPending(true);
    setOverride({ base, until: minutes === null ? null : new Date(Date.now() + minutes * 60_000).toISOString() });
    try {
      const res = await setSnooze(checkId, minutes);
      setOverride({ base, until: res.snoozedUntil });
      onChanged?.();
    } catch (e) {
      setOverride(null);
      setError(e instanceof Error ? e.message : "Could not update the snooze.");
    } finally {
      setPending(false);
    }
  }

  // Rows can sit inside a link (incident cards) or a clickable row: keep clicks here from navigating.
  const stop = (e: SyntheticEvent) => { e.stopPropagation(); };

  return (
    <span className="f04-row" onClick={stop}>
      {snoozed && until && <SnoozedBadge until={until} now={now} />}
      {showMenu && <SnoozeMenu snoozed={snoozed} disabled={pending} onSelect={(m) => void choose(m)} />}
      {error && <span className="f04-error" role="alert">{error}</span>}
    </span>
  );
}
