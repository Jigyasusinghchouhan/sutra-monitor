// Presentation helpers shared by the dashboard pages. Status labels never live here — they come from ./status.
import { heartbeatAgeLabel } from "./status";
import type { ComponentCategory } from "./components";

export const CATEGORY_LABEL: Record<ComponentCategory | "other", string> = { service: "Service", docker: "Docker", process: "Process", database: "Database", other: "Other" };
export const CATEGORY_OPTIONS = (["service", "docker", "process", "database"] as const).map((value) => ({ value, label: CATEGORY_LABEL[value] }));

export const pct = (v: number | null | undefined, digits = 0) => (v == null ? "–" : `${v.toFixed(digits)}%`);
export const dash = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? "–" : String(v));

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "–" : d.toLocaleString();
}
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "–" : d.toLocaleTimeString();
}
/** "12s ago" style label from an ISO timestamp (uses the shared heartbeatAgeLabel wording). */
export function ageFromIso(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? "never" : heartbeatAgeLabel(Math.max(0, Math.round((now - t) / 1000)));
}
export function fmtUptime(seconds: number | null | undefined): string {
  if (seconds == null) return "–";
  const days = Math.floor(seconds / 86400), hours = Math.floor((seconds % 86400) / 3600), minutes = Math.floor((seconds % 3600) / 60);
  return days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}
export const checkTypeLabel = (t: string) => t.replaceAll("_", " ");

/** Bytes (e.g. PM2 process RSS) as "512 MB" / "1.4 GB". */
export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes == null) return "–";
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

/** Tone class for a resource percentage when the API did not give us a status (list views). */
export function pctTone(v: number | null | undefined, warn = 80, crit = 90): "good" | "warning" | "critical" | "unknown" {
  if (v == null) return "unknown";
  return v >= crit ? "critical" : v >= warn ? "warning" : "good";
}

/** Metric levels (MetricsDto.current.*.status) — not a status.ts vocabulary; see report. */
export const METRIC_LEVEL = {
  ok: { label: "OK", tone: "good" },
  warning: { label: "Warning", tone: "warning" },
  critical: { label: "Critical", tone: "critical" },
  unknown: { label: "No data", tone: "unknown" },
} as const;

export const num = (v: number | null | undefined) => (v == null ? -1 : v);

export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to fallback
    }
  }
  if (typeof document !== "undefined") {
    try {
      const el = document.createElement("textarea");
      el.value = text;
      el.setAttribute("readonly", "");
      el.style.position = "fixed";
      el.style.left = "-9999px";
      el.style.top = "-9999px";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(el);
      if (ok) return true;
    } catch {
      // Ignore fallback error
    }
  }
  return false;
}

/** Pipeline status (DashboardSummaryDto.pipeline.status) — not in status.ts; see report. */
export const PIPELINE_LEVEL = {
  ok: { label: "Running", tone: "good" },
  degraded: { label: "Degraded", tone: "warning" },
  stopped: { label: "Stopped", tone: "critical" },
} as const;

export const sumCounts = (...c: Array<{ running: number; failed: number; stopped: number; total: number }>) =>
  c.reduce((a, x) => ({ running: a.running + x.running, failed: a.failed + x.failed, stopped: a.stopped + x.stopped, total: a.total + x.total }), { running: 0, failed: 0, stopped: 0, total: 0 });

/** Sort ranks: lower = needs attention first (ascending sort puts the worst on top). */
export const RANK = {
  agent: { offline: 0, stale: 1, pending: 2, connected: 3 } as Record<string, number>,
  health: { unhealthy: 0, unknown: 1, healthy: 2 } as Record<string, number>,
  component: { failed: 0, stopped: 1, running: 2 } as Record<string, number>,
  check: { failing: 0, unknown: 1, passing: 2, disabled: 3 } as Record<string, number>,
  incident: { open: 0, auto_resolved: 1, resolved: 2 } as Record<string, number>,
  severity: { critical: 0, warning: 1, info: 2 } as Record<string, number>,
  notification: { failed: 0, retrying: 1, pending: 2, skipped: 3, sent: 4 } as Record<string, number>,
};

export const CHANNEL_LABEL: Record<string, string> = { teams: "Microsoft Teams", smtp: "Email", power_automate: "Power Automate", slack: "Slack", teams_webhook: "Microsoft Teams (webhook)", pagerduty: "PagerDuty", webhook: "Signed webhook", google_chat: "Google Chat", email: "Email (recipient list)" };
