"use client";

import { ErrorState } from "@/components/ui";
import { errorHeadline } from "@/lib/features/f13-states";
import type { StateActionInput } from "./parts";

/**
 * An API call failed: a short headline chosen from the status (403 / 404 / 5xx / network …),
 * Retry, and the raw error behind a "Show details" toggle (secrets masked).
 */
export function ApiErrorState({ error, onRetry, fallback, action, className }: {
  error: unknown; onRetry?: () => unknown; fallback?: string; action?: StateActionInput; className?: string;
}) {
  return <ErrorState title={errorHeadline(error, fallback)} details={error} onRetry={onRetry} action={action} className={className} />;
}
