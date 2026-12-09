"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { describeFresh } from "@/lib/features/f09-alert-signal";
import type { ActiveSignal } from "@/lib/features/f09-use-critical-alert-signal";
import "./f09.css";

const noopSubscribe = () => () => {};
/** true on the client after hydration, false during SSR — portals need document.body. */
function useIsClient(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}

/**
 * Renders the red full-screen border flash and the toast dock (bottom-right) in a portal on <body>, so a
 * transformed ancestor never breaks `position: fixed`. `controls` render under the toast in the same dock.
 */
export function SignalSurface({ active, onDismiss, controls }: { active: ActiveSignal | null; onDismiss: () => void; controls?: ReactNode }) {
  const isClient = useIsClient();
  if (!isClient) return null;
  return createPortal(
    <>
      {active && <div key={active.key} className="f09-flash" aria-hidden="true" data-testid="f09-flash" />}
      <div className="f09-dock">
        {active && <AlertToast key={active.key} signal={active} onDismiss={onDismiss} />}
        {controls}
      </div>
    </>,
    document.body,
  );
}

function AlertToast({ signal, onDismiss }: { signal: ActiveSignal; onDismiss: () => void }) {
  const copy = describeFresh(signal.incidents);
  if (!copy) return null;
  return (
    <div className="f09-toast" role="alert" aria-live="assertive">
      <TriangleAlert className="f09-toast-icon" aria-hidden="true" />
      <div className="f09-toast-body">
        <div className="f09-toast-kicker">{signal.test ? "Test · critical incident" : "New critical incident"}</div>
        <Link href={copy.href} className="f09-toast-title" onClick={onDismiss}>{copy.title}</Link>
        {copy.detail && <div className="f09-toast-detail">{copy.detail}</div>}
        {copy.more > 0 && <Link href="/incidents" className="f09-toast-more" onClick={onDismiss}>+{copy.more} more critical {copy.more === 1 ? "incident" : "incidents"}</Link>}
      </div>
      <Button variant="icon" size="icon-xs" className="f09-toast-close" aria-label="Dismiss alert" onClick={onDismiss}><X size={14} aria-hidden="true" /></Button>
      <span className="f09-toast-timer" aria-hidden="true" />
    </div>
  );
}
