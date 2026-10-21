// THE status vocabulary of the product. Backend and UI both import this file: nobody invents another label for
// the same thing. Values are what the API returns; `label` is what the UI shows; `tone` picks the badge colour.
export type Tone = "good" | "warning" | "critical" | "info" | "unknown";
type Entry = { label: string; tone: Tone };
const table = <T extends string>(e: Record<T, Entry>) => e;

/** Agent connectivity, derived from heartbeat age (<=90 s connected, <=10 min stale, else offline). */
export const AGENT_STATUS = table({
  connected: { label: "Connected", tone: "good" },
  stale: { label: "Stale", tone: "warning" },
  offline: { label: "Offline", tone: "critical" },
  pending: { label: "Pending", tone: "unknown" }, // enrolled but never reported
});
export type AgentStatus = keyof typeof AGENT_STATUS;

/** Overall server health: healthy only when the agent is connected AND every active check passes. */
export const HEALTH_STATUS = table({
  healthy: { label: "Healthy", tone: "good" },
  unhealthy: { label: "Unhealthy", tone: "critical" },
  unknown: { label: "Unknown", tone: "unknown" },
});
export type HealthStatus = keyof typeof HEALTH_STATUS;

/** A service / container / process / database as reported by the agent. */
export const COMPONENT_STATUS = table({
  running: { label: "Running", tone: "good" },
  failed: { label: "Failed", tone: "critical" },
  stopped: { label: "Stopped", tone: "warning" },
});
export type ComponentStatus = keyof typeof COMPONENT_STATUS;

/** A health check. "disabled" wins over its last result. */
export const CHECK_STATUS = table({
  passing: { label: "Passing", tone: "good" },
  failing: { label: "Failing", tone: "critical" },
  disabled: { label: "Disabled", tone: "unknown" },
  unknown: { label: "No data", tone: "unknown" },
});
export type CheckStatus = keyof typeof CHECK_STATUS;

/** Incident lifecycle. `acknowledged` is a separate boolean on the incident, not a status. */
export const INCIDENT_STATUS = table({
  open: { label: "Open", tone: "critical" },
  resolved: { label: "Resolved", tone: "good" },
  auto_resolved: { label: "Auto Resolved", tone: "good" },
});
export type IncidentStatus = keyof typeof INCIDENT_STATUS;

/** Notification delivery. DB statuses map: pending|sending -> pending, retrying -> retrying, sent -> sent,
 * exhausted -> failed, skipped -> skipped (deliberately not sent; not a failure). */
export const NOTIFICATION_STATUS = table({
  pending: { label: "Pending", tone: "warning" },
  sent: { label: "Sent", tone: "good" },
  failed: { label: "Failed", tone: "critical" },
  retrying: { label: "Retrying", tone: "warning" },
  skipped: { label: "Skipped", tone: "unknown" },
});
export type NotificationStatus = keyof typeof NOTIFICATION_STATUS;

export const HOSTING = table({ aws: { label: "AWS", tone: "info" }, on_prem: { label: "On-Prem", tone: "unknown" } });
export type Hosting = keyof typeof HOSTING;

export const ACTIVE_STATE = table({ active: { label: "Active", tone: "good" }, disabled: { label: "Disabled", tone: "unknown" } });

export const SEVERITY = table({ critical: { label: "Critical", tone: "critical" }, warning: { label: "Warning", tone: "warning" }, info: { label: "Info", tone: "info" } });
export type Severity = keyof typeof SEVERITY;

export function incidentStatus(dbStatus: string, autoResolved: boolean): IncidentStatus {
  if (dbStatus === "resolved") return autoResolved ? "auto_resolved" : "resolved";
  return "open"; // open + acknowledged
}

export function notificationStatus(dbStatus: string): NotificationStatus {
  switch (dbStatus) {
    case "sent": return "sent";
    case "retrying": return "retrying";
    case "exhausted": case "failed": return "failed";
    case "skipped": return "skipped";
    default: return "pending"; // pending, sending
  }
}

export function componentStatus(running: boolean, failed: boolean): ComponentStatus {
  return failed ? "failed" : running ? "running" : "stopped";
}

export function checkStatus(active: boolean, latest: string | null): CheckStatus {
  if (!active) return "disabled";
  return latest === "ok" ? "passing" : latest === "fail" ? "failing" : "unknown";
}

export function heartbeatAgeLabel(sec: number | null): string {
  if (sec === null) return "never";
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  if (sec < 172800) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}

export const FREQUENCIES = [
  { seconds: 10, label: "10 seconds" }, { seconds: 30, label: "30 seconds" }, { seconds: 60, label: "1 minute" }, { seconds: 300, label: "5 minutes" },
] as const;
export const frequencyLabel = (seconds: number) => FREQUENCIES.find((f) => f.seconds === seconds)?.label ?? `${seconds} seconds`;
