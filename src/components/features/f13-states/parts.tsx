"use client";

// F13 — the visual building blocks used by EmptyState / ErrorState in src/components/ui.tsx.
// IMPORTANT: this file must NOT import "@/components/ui" (ui.tsx imports this file).

import Link from "next/link";
import { isValidElement, useId, useState, type ComponentType, type ReactNode } from "react";
import {
  Activity, Bell, CircleAlert, CircleCheck, Clock, Container, Inbox, PartyPopper, Plug, SearchX, Server, SquareTerminal, Workflow, WifiOff,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/ui-format";
import { formatErrorDetails, isStateActionSpec, isStateIconPreset, type StateActionSpec, type StateIconPreset } from "@/lib/features/f13-states";
import "./f13.css";

export const STATE_PRESET_ICONS: Record<StateIconPreset, LucideIcon> = {
  inbox: Inbox,
  search: SearchX,
  servers: Server,
  agent: Plug,
  containers: Container,
  processes: Workflow,
  services: SquareTerminal,
  checks: Activity,
  "incidents-clear": CircleCheck,
  "all-clear": PartyPopper,
  notifications: Bell,
  error: CircleAlert,
  offline: WifiOff,
  clock: Clock,
};

/** What an `icon` prop may be: a rendered element (legacy), a lucide/any icon component, or a preset name. */
export type StateIconSource = ReactNode | LucideIcon | ComponentType<{ className?: string }> | StateIconPreset;

function isComponentLike(value: unknown): boolean {
  if (typeof value === "function") return true;
  // forwardRef / memo components (lucide icons are forwardRef objects) carry $$typeof but are not elements.
  return typeof value === "object" && value !== null && !isValidElement(value) && "$$typeof" in value;
}

/** Renders the icon of an empty/error state. Elements pass through untouched (backward compatible). */
export function StateIcon({ icon, fallback, className = "icon-svg" }: { icon?: StateIconSource; fallback?: StateIconSource; className?: string }) {
  const source = icon === undefined || icon === null || icon === false ? fallback : icon;
  if (source === undefined || source === null || source === false) return null;
  if (isStateIconPreset(source)) {
    const Preset = STATE_PRESET_ICONS[source];
    return <Preset className={className} aria-hidden="true" />;
  }
  if (isComponentLike(source)) {
    const Comp = source as unknown as ComponentType<{ className?: string }>;
    return <Comp className={className} />;
  }
  return <>{source as ReactNode}</>;
}

/** An `action` prop: either any ReactNode (legacy) or `{ label, onClick | href }`. */
export type StateActionInput = ReactNode | StateActionSpec;

export function StateAction({ action }: { action?: StateActionInput }) {
  if (action === undefined || action === null || action === false) return null;
  if (!isStateActionSpec(action)) return <>{action}</>;
  const variant = action.variant ?? "primary";
  if (action.href) {
    return <Button asChild variant={variant} size="sm"><Link href={action.href} onClick={action.onClick}>{action.label}</Link></Button>;
  }
  return <Button type="button" variant={variant} size="sm" onClick={action.onClick}>{action.label}</Button>;
}

/** The "Show details" toggle under an error: the formatted (secret-masked) error, copyable. */
export function ErrorDetails({ details, label = "Show details" }: { details: unknown; label?: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const id = useId();
  const text = formatErrorDetails(details);
  if (!text) return null;
  async function copy() {
    if (await copyText(text)) { setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
  }
  return (
    <div className="f13-details">
      <Button type="button" variant="ghost" size="sm" className="f13-details-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide details" : label}
      </Button>
      {open && (
        <div className="f13-details-body" id={id}>
          <pre className="mono f13-details-pre">{text}</pre>
          <Button type="button" variant="ghost" size="sm" onClick={() => void copy()}>{copied ? "Copied" : "Copy details"}</Button>
        </div>
      )}
    </div>
  );
}

/** Retry button that shows "Retrying…" while a returned promise is pending. */
export function RetryButton({ onRetry, label = "Retry" }: { onRetry: () => unknown; label?: string }) {
  const [busy, setBusy] = useState(false);
  function run() {
    let result: unknown;
    try { result = onRetry(); } catch { return; }
    if (result && typeof (result as Promise<unknown>).then === "function") {
      setBusy(true);
      (result as Promise<unknown>).then(() => setBusy(false), () => setBusy(false));
    }
  }
  return <Button type="button" variant="secondary" size="sm" onClick={run} disabled={busy}>{busy ? "Retrying…" : label}</Button>;
}
