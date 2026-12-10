"use client";

import { ReactNode, useSyncExternalStore } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton as ShadcnSkeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { IconAlertCircle, IconAlertTriangle, IconCheckCircle, IconMinusCircle, type IconProps } from "./icons";
import { ErrorDetails, RetryButton, StateAction, StateIcon, type StateActionInput, type StateIconSource } from "./features/f13-states/parts";
import { isStateActionSpec } from "@/lib/features/f13-states";

export type Status = "good" | "warning" | "critical" | "info" | "unknown";

const statusIcon: Record<Status, (props: IconProps) => React.JSX.Element> = {
  good: IconCheckCircle,
  warning: IconAlertTriangle,
  critical: IconAlertCircle,
  info: IconAlertCircle,
  unknown: IconMinusCircle,
};

export function StatusBadge({ status, label, withIcon = false }: { status: Status; label: string; withIcon?: boolean }) {
  const Icon = statusIcon[status];
  return (
    <Badge variant={status}>
      {withIcon ? <Icon className="badge-icon" /> : <span className="dot" />}
      {label}
    </Badge>
  );
}


/**
 * Empty state. Legacy props (`icon` element, `title`, `body`, `action` node) render exactly as before.
 * F13 additions (all optional): `icon` may also be a lucide icon component or a preset name
 * ("containers", "incidents-clear", …); `description` (wins over `body`); `action` may be
 * `{ label, onClick | href }`; `tone="positive"` for "all good" states; `compact` for tight panels.
 */
export function EmptyState({ icon, title, body, description, action, tone = "neutral", compact = false, className, children }: {
  icon?: StateIconSource; title?: ReactNode; body?: ReactNode; description?: ReactNode; action?: StateActionInput;
  tone?: "neutral" | "positive"; compact?: boolean; className?: string; children?: ReactNode;
}) {
  const text = description ?? body;
  const cls = ["empty-state", tone === "positive" ? "f13-positive" : "", compact ? "f13-compact" : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <div className={cls}>
      <StateIcon icon={icon} fallback={tone === "positive" ? "all-clear" : undefined} />
      {title !== undefined && title !== null && title !== "" && <strong>{title}</strong>}
      {text !== undefined && text !== null && text !== "" && (description !== undefined ? <span className="f13-state-desc">{text}</span> : <span>{text}</span>)}
      {isStateActionSpec(action) ? <div className="f13-state-action"><StateAction action={action} /></div> : action}
      {children}
    </div>
  );
}

/**
 * Error state. Legacy props (`message`, `onRetry`) render as before (a Retry button whenever
 * `onRetry` is given). F13 additions (all optional): `title` (headline, wins over `message`),
 * `description`, `details` (anything — Error, string, JSON — shown behind a "Show details" toggle,
 * secrets masked), `action` (`{ label, onClick | href }` or a node), `icon`, `retryLabel`.
 */
export function ErrorState({ message, onRetry, title, description, details, action, icon, retryLabel, className }: {
  message?: string; onRetry?: () => unknown; title?: ReactNode; description?: ReactNode; details?: unknown;
  action?: StateActionInput; icon?: StateIconSource; retryLabel?: string; className?: string;
}) {
  // With a `title`, a legacy `message` moves under it (unless a `description` is given).
  const sub = description ?? (title !== undefined ? message : undefined);
  return (
    <div className={className ? `error-state ${className}` : "error-state"} role="alert">
      {icon !== undefined ? <StateIcon icon={icon} className="icon-svg error-icon" /> : <IconAlertCircle className="icon-svg error-icon" />}
      <strong>{title ?? message ?? "Unable to retrieve data."}</strong>
      {sub !== undefined && sub !== null && sub !== "" && <span className="f13-state-desc">{sub}</span>}
      {(onRetry || action) && (
        <div className="f13-state-actions">
          {onRetry && <RetryButton onRetry={onRetry} label={retryLabel} />}
          <StateAction action={action} />
        </div>
      )}
      {details !== undefined && details !== null && details !== "" && <ErrorDetails details={details} />}
    </div>
  );
}

export function Skeleton({ height = 14, width = "100%", circle = false, className }: { height?: number; width?: number | string; circle?: boolean; className?: string }) {
  return <ShadcnSkeleton aria-hidden="true" className={[circle ? "is-circle" : "", className ?? ""].filter(Boolean).join(" ") || undefined} style={{ height, width }} />;
}

/** Status as icon + text (never colour alone). Tone colours come from the reserved status tokens. */
export function StatusPill({ status, label, size = "md", className }: { status: Status; label: string; size?: "sm" | "md"; className?: string }) {
  const Icon = statusIcon[status];
  return (
    <span className={["status-pill", `tone-${status}`, size === "sm" ? "sm" : "", className ?? ""].filter(Boolean).join(" ")}>
      <Icon aria-hidden="true" />
      {label}
    </span>
  );
}

function subscribeSecond(cb: () => void) {
  const id = window.setInterval(cb, 1000);
  return () => window.clearInterval(id);
}
const nowSecond = () => Math.floor(Date.now() / 1000);
const noNow = () => null;

function formatAge(sec: number): string {
  if (sec < 5) return "just now";
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

/** "updated 12s ago" — re-renders every second client-side; renders nothing for a missing timestamp. `staleAfterSec` flags old data in text and colour. */
export function FreshnessLabel({ at, prefix = "updated", staleAfterSec, className }: { at: string | number | Date | null | undefined; prefix?: string; staleAfterSec?: number; className?: string }) {
  const now = useSyncExternalStore(subscribeSecond, nowSecond, noNow);
  const ts = at == null ? NaN : new Date(at).getTime();
  if (Number.isNaN(ts)) return null;
  const iso = new Date(ts).toISOString();
  if (now === null) return <time dateTime={iso} className={`freshness ${className ?? ""}`.trim()}>{prefix}</time>;
  const age = Math.max(0, now - Math.floor(ts / 1000));
  const stale = staleAfterSec !== undefined && age > staleAfterSec;
  return (
    <time dateTime={iso} title={new Date(ts).toLocaleString()} className={`freshness ${stale ? "is-stale" : ""} ${className ?? ""}`.trim()}>
      {prefix} {formatAge(age)}{stale ? " (stale)" : ""}
    </time>
  );
}

export function TableSkeleton({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="table-wrap" aria-hidden="true">
      <Table variant="Sutra">
        <thead>
          <tr>
            {Array.from({ length: cols }).map((_, c) => (
              <th key={c} style={{ height: "calc(var(--table-row-h, 32px) - 2px)" }}>
                <Skeleton height={10} width={c === 0 ? "60%" : "40%"} />
              </th>
            ))}
          </tr>
        </thead>
        <TableBody>
          {Array.from({ length: rows }).map((_, r) => (
            <TableRow key={r} style={{ height: "var(--table-row-h, 32px)" }}>
              {Array.from({ length: cols }).map((__, c) => (
                <TableCell key={c} style={{ height: "var(--table-row-h, 32px)", padding: "var(--table-pad-y, 4px) 10px" }}>
                  <Skeleton height={12} width={c === 0 ? "75%" : c === cols - 1 ? "40%" : "55%"} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** A single flat surface with a quiet 13px uppercase header. Content separates with hairlines, never nested boxes. */
export function Panel({ title, count, actions, children, className = "", flush = false, sub }: { title: ReactNode; count?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; flush?: boolean; sub?: ReactNode }) {
  return (
    <section aria-label={typeof title === "string" ? title : undefined} className={`panel ${className}`.trim()}>
      <header className="panel-head">
        <div className="panel-title"><h2>{title}</h2>{count !== undefined && <Badge variant="count" className="tabular">{count}</Badge>}{sub && <span className="panel-sub">{sub}</span>}</div>
        {actions && <div className="panel-actions">{actions}</div>}
      </header>
      <div className={flush ? "panel-body flush" : "panel-body"}>{children}</div>
    </section>
  );
}
