// F15 — builds the alert preview from a made-up SAMPLE incident with the worker's own formatters, so what the
// Configuration page shows is byte-for-byte what the worker would send for an incident like this one.
// Server-only (imported by the API route): it pulls in apps/worker/src/formatters.ts.
import {
  emailHtml, emailSubject, emailText, notificationSubject, powerAutomatePayload, teamsAdaptiveCard, type Notification,
} from "../../../apps/worker/src/formatters";
import type { F15AdaptiveCard, F15Channel, F15EventType, F15Preview } from "./f15-types";

/** All-zero id: obviously not a real incident (and it never resolves to one). */
export const F15_SAMPLE_INCIDENT_ID = "00000000-0000-0000-0000-000000000000";
export const F15_SAMPLE_SERVER = "web-01 (SAMPLE)";

/** A realistic but entirely fictional incident: no real server, check, address, log line or secret. */
export function sampleNotification(channel: F15Channel, eventType: F15EventType, now: Date = new Date()): Notification {
  const recovery = eventType === "recovery";
  const openedAt = new Date(now.getTime() - 23 * 60_000).toISOString();
  return {
    id: "f15-sample-preview",
    channel: channel === "email" ? "smtp" : channel === "power_automate" ? "power_automate" : "teams",
    eventType,
    attempts: 1,
    maxAttempts: 5,
    incidentStatus: recovery ? "resolved" : "open",
    message: null,
    checkName: "nginx.service",
    checkType: "systemd_service",
    serverId: "00000000-0000-0000-0000-000000000001",
    serverName: F15_SAMPLE_SERVER,
    summary: "SAMPLE ALERT — nginx.service is not active on web-01. This is a preview, not a real incident.",
    severity: "critical",
    incidentId: F15_SAMPLE_INCIDENT_ID,
    openedAt,
    environment: "aws",
    config: { unit: "nginx.service" },
    image: null,
    resolvedAt: recovery ? now.toISOString() : null,
    autoResolved: recovery,
    failureDetail: {
      state: "failed",
      reason: "exit-code 1",
      restarts: 3,
      recentLogs: [
        "Starting A high performance web server and a reverse proxy server...",
        "nginx: [emerg] bind() to 0.0.0.0:443 failed (98: Address already in use)",
        "nginx.service: Main process exited, code=exited, status=1/FAILURE",
        "nginx.service: Failed with result 'exit-code'.",
      ],
    },
  };
}

/** The escalation webhook only ever receives escalations (incidents.ts queueEscalations), whatever was selected. */
export function effectiveEventType(channel: F15Channel, eventType: F15EventType): F15EventType {
  return channel === "escalation" ? "escalation" : eventType;
}

export function buildF15Preview(channel: F15Channel, requestedEventType: F15EventType, now: Date = new Date()): F15Preview {
  const eventType = effectiveEventType(channel, requestedEventType);
  const notification = sampleNotification(channel, eventType, now);
  const subject = notificationSubject(notification);
  const base = { sample: true as const, channel, eventType };
  if (channel === "email") {
    const mailSubject = emailSubject(notification);
    return { ...base, subject: mailSubject, html: emailHtml(notification, mailSubject), text: emailText(notification, mailSubject) };
  }
  if (channel === "power_automate") {
    return { ...base, subject, json: powerAutomatePayload(notification, subject, now.toISOString()) };
  }
  // teams + escalation: both are the Teams Adaptive Card (escalation goes to the separate escalation webhook).
  return { ...base, teamsCard: teamsAdaptiveCard(notification) as F15AdaptiveCard };
}
