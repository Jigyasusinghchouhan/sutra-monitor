import { safeFetch } from "./safe-fetch.js";
import { getPipelineStatus, type Queryable } from "./pipeline-status.js";

/**
 * Dead-man's switch. Everything else in this system lives on one host/database, so if the host, the
 * network or the worker dies, nothing inside can raise the alarm. This pings an EXTERNAL service
 * (Healthchecks.io, Dead Man's Snitch, Better Stack heartbeat, UptimeRobot heartbeat...) every minute
 * ONLY while the monitoring pipeline is genuinely healthy. When pings stop, that service alerts people
 * on its own: silence IS the signal.
 *
 * Configure with MONITOR_DEADMAN_URL (unset = disabled, and the dashboard says so).
 */
export function deadmanConfigured(): boolean { return Boolean(process.env.MONITOR_DEADMAN_URL); }

export async function pingDeadman(db: Queryable): Promise<{ pinged: boolean; reason?: string }> {
  const url = process.env.MONITOR_DEADMAN_URL;
  if (!url) return { pinged: false, reason: "not configured" };
  const status = await getPipelineStatus(db);
  if (status.overall === "stopped") return { pinged: false, reason: status.reasons[0] ?? "pipeline stopped" };
  const response = await safeFetch(url, { method: "GET", followRedirects: true, maxRedirects: 2, timeoutMs: 10_000 });
  if (response.status < 200 || response.status >= 300) throw new Error(`dead-man endpoint returned ${response.status}`);
  return { pinged: true };
}
