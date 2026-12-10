import type { PoolClient } from "pg";
import { checkCategory, componentName, failureDetails, failureSummaryLine, flipEventPrefix, issueLabel } from "./describe.js";
import { recordEvent } from "./events.js";

// How long a server can go without a heartbeat before its agent is considered offline.
// Default gives a few missed 20s heartbeats worth of margin before alerting on network jitter.
export const agentOfflineTimeoutMs = Number(process.env.MONITOR_AGENT_OFFLINE_TIMEOUT_MS ?? 90_000);

export type Check = {
  id: string;
  checkType: string;
  name: string;
  config: Record<string, unknown>;
  serverId: string | null;
  intervalSec: number;
  failureThreshold: number;
  recoveryThreshold: number;
  severity: "info" | "warning" | "critical";
  lastProbedAt?: string | null;
  /** Latest recorded result status, and whether an incident is currently open (worker cycle query). */
  lastStatus?: string | null;
  hasActiveIncident?: boolean;
  /** False-alert reduction (migration 049). */
  retryIntervalSec?: number | null;
  confirmations?: number;
  flapCooldownMinutes?: number | null;
};


/** One heartbeat check per live (active/stale) server, created as soon as the server exists so a
 * dead agent is always detected. Revoked servers get their heartbeat check archived and any open
 * incident resolved, so decommissioning a host never leaves a permanent false alarm. */
/** Which optional channels are switched on (default on). Disabled channels get no notification rows at all. */
async function optionalChannels(client: PoolClient): Promise<{ powerAutomate: boolean; escalation: boolean }> {
  const r = await client.query("SELECT power_automate_enabled, escalation_enabled FROM notification_settings WHERE id = true");
  return { powerAutomate: r.rows[0]?.power_automate_enabled ?? true, escalation: r.rows[0]?.escalation_enabled ?? true };
}

export async function syncAgentHeartbeatChecks(client: PoolClient) {
  await client.query(`
    INSERT INTO checks (check_type, name, server_id, config, severity, failure_threshold, recovery_threshold, interval_sec)
    SELECT 'agent_heartbeat', 'Agent heartbeat — ' || s.display_name, s.id, '{}'::jsonb, 'critical', 2, 1, 15
    FROM servers s
    WHERE s.revoked_at IS NULL AND s.status IN ('active', 'stale')
    ON CONFLICT (server_id) WHERE check_type = 'agent_heartbeat' AND archived_at IS NULL
    DO NOTHING
  `);
  await client.query(`
    UPDATE incidents SET status = 'resolved', resolved_at = now(), auto_resolved = true
    WHERE status IN ('open', 'acknowledged')
      AND check_id IN (SELECT c.id FROM checks c JOIN servers s ON s.id = c.server_id WHERE c.check_type = 'agent_heartbeat' AND s.revoked_at IS NOT NULL)
  `);
  await client.query(`
    UPDATE checks c SET archived_at = now() FROM servers s
    WHERE s.id = c.server_id AND c.check_type = 'agent_heartbeat' AND c.archived_at IS NULL AND s.revoked_at IS NOT NULL
  `);
}

/** Incidents whose check was archived/deleted/disabled/paused can never be re-evaluated, so they would stay open
 * forever (and escalate/remind). Resolve them; no recovery notice is sent for a check that no longer exists. */
export async function resolveOrphanedIncidents(client: PoolClient): Promise<number> {
  const r = await client.query(`
    UPDATE incidents SET status = 'resolved', resolved_at = now(), auto_resolved = true
    WHERE status IN ('open', 'acknowledged')
      AND check_id IN (SELECT id FROM checks WHERE archived_at IS NOT NULL OR enabled = false OR paused_at IS NOT NULL)`);
  return r.rowCount ?? 0;
}

/** Server lifecycle: pending -> active -> stale -> (active again on a fresh heartbeat) | revoked.
 * Set-based and cheap, runs every cycle so the dashboard's status never lags behind reality. */
export async function sweepServerStatuses(client: PoolClient) {
  const timeoutSec = agentOfflineTimeoutMs / 1000;
  const wentStale = await client.query(
    `UPDATE servers SET status = 'stale' WHERE status = 'active' AND revoked_at IS NULL
       AND last_heartbeat < now() - make_interval(secs => $1) RETURNING id, display_name, EXTRACT(EPOCH FROM (now() - last_heartbeat))::int AS age`,
    [timeoutSec],
  );
  const recovered = await client.query(
    `UPDATE servers SET status = 'active' WHERE status = 'stale' AND revoked_at IS NULL
       AND last_heartbeat >= now() - make_interval(secs => $1) RETURNING id, display_name`,
    [timeoutSec],
  );
  for (const row of wentStale.rows) {
    console.warn(JSON.stringify({ event: "agent_stale", server: row.display_name }));
    await recordEvent(client, { type: "agent.disconnected", serverId: row.id, subject: row.display_name, detail: `No heartbeat for ${row.age}s` });
  }
  for (const row of recovered.rows) {
    console.log(JSON.stringify({ event: "agent_recovered", server: row.display_name }));
    await recordEvent(client, { type: "agent.connected", serverId: row.id, subject: row.display_name, detail: "Heartbeat resumed" });
  }
}

/** Fails once a server's last heartbeat is older than the offline timeout — the only signal that
 * doesn't come from the agent itself, since a truly offline agent can't report its own status.
 * Evaluated from the heartbeat timestamp, never from old check results. */
export async function agentHeartbeatProbe(client: PoolClient, check: Check) {
  const result = await client.query(
    "SELECT last_heartbeat, enrolled_at, revoked_at, EXTRACT(EPOCH FROM (now() - COALESCE(last_heartbeat, enrolled_at))) * 1000 AS age_ms FROM servers WHERE id = $1", [check.serverId]);
  const row = result.rows[0];
  if (!row || row.revoked_at) return { status: "unknown", detail: { reason: "server not found or revoked" } } as const;
  const reference = row.last_heartbeat ?? row.enrolled_at;
  if (!reference) return { status: "unknown", detail: { reason: "no heartbeat received yet" } } as const;

  const ageMs = Number(row.age_ms); // computed by the database clock, like the status sweep: no worker/DB clock-skew mismatch
  const offline = ageMs > agentOfflineTimeoutMs;
  return { status: offline ? "fail" : "ok", detail: { lastHeartbeat: row.last_heartbeat, ageMs, neverReported: !row.last_heartbeat } } as const;
}

// An open-ended maintenance window (no end time) used to suppress alerts for that check/server FOREVER if someone
// forgot to close it. It now stops suppressing after this many hours.
const MAINTENANCE_OPEN_ENDED_MAX_HOURS = Number(process.env.MONITOR_MAINTENANCE_OPEN_ENDED_MAX_HOURS ?? 24);

/** The active maintenance window covering this check (or its server), if any — data collection
 * continues either way, this only gates opening a new incident. Returns the window id so a
 * suppressed failure can still be traced back to what suppressed it. */
export async function activeMaintenanceWindow(client: PoolClient, check: Check): Promise<string | null> {
  const result = await client.query(
    `SELECT id FROM maintenance_windows
     WHERE ended_at IS NULL AND starts_at <= now()
         AND ((ends_at IS NOT NULL AND ends_at > now()) OR (ends_at IS NULL AND starts_at > now() - make_interval(hours => $3)))
       AND ((scope = 'check' AND check_id = $1) OR (scope = 'server' AND server_id = $2))
     LIMIT 1`,
    [check.id, check.serverId, MAINTENANCE_OPEN_ENDED_MAX_HOURS],
  );
  return result.rows[0]?.id ?? null;
}

/** If this check's most recent incident resolved within the flapping-cooldown window, returns when the cooldown
 * ends. External notifications for a NEW incident are not dropped (the old behaviour left a persistent failure
 * unannounced for hours) — they are DEFERRED until then, and the delivery step skips them if the incident has
 * recovered by that time. So a genuine flapper stays quiet, a persistent failure still pages. */
export async function flappingHoldUntil(client: PoolClient, check: Check, cooldownMinutes: number): Promise<Date | null> {
  if (cooldownMinutes <= 0) return null;
  const result = await client.query(
    `SELECT resolved_at + ($2 * interval '1 minute') AS until FROM incidents
     WHERE check_id = $1 AND status = 'resolved' AND resolved_at > now() - ($2 * interval '1 minute') ORDER BY resolved_at DESC LIMIT 1`,
    [check.id, cooldownMinutes],
  );
  return result.rows[0]?.until ?? null;
}

/** F04: true while the check is snoozed (snoozed_until in the future). Compared with the DB clock on every call, so an
 * expired snooze needs no cleanup job: it simply stops matching. */
export async function checkSnoozed(client: PoolClient, checkId: string): Promise<boolean> {
  const result = await client.query("SELECT 1 FROM checks WHERE id = $1 AND snoozed_until > now()", [checkId]);
  return (result.rowCount ?? 0) > 0;
}

function failureSummary(check: Check, consecutiveFailures: number): string {
  if (check.checkType === "agent_heartbeat") {
    return `No heartbeat from ${check.name.replace(/^Agent heartbeat — /, "")} for over ${Math.round(agentOfflineTimeoutMs / 1000)}s — the monitoring agent or the host itself may be down. Checks on this server are NOT being monitored until it recovers.`;
  }
  if (check.checkType === "k8s_workload" || check.checkType === "k8s_node") return `${typeof check.config.description === "string" ? check.config.description : check.name} (cluster ${check.name.split(":")[0]})`;
  if (check.checkType === "external_alert") return `${check.name} — ${typeof check.config.description === "string" ? check.config.description : "reported by an external alert source"}${typeof check.config.sourceName === "string" ? ` (via ${check.config.sourceName})` : ""}`.slice(0, 1000);
  if (check.checkType === "metric_rule") return `Alert rule firing: ${check.name} — ${typeof check.config.description === "string" ? check.config.description : "condition met"}`;
  return `${check.name} has failed ${consecutiveFailures} consecutive checks`;
}

/** Evaluates one check inside ONE transaction: the incident row and its notification rows commit
 * together or not at all (no incident without its alerts, no orphan alerts), and a per-check
 * advisory lock serialises concurrent evaluators so two workers can never both open an incident. */
export async function evaluateIncident(client: PoolClient, check: Check, flappingCooldownMinutes = 0) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`incident:${check.id}`]);
    await evaluateIncidentLocked(client, check, flappingCooldownMinutes);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function evaluateIncidentLocked(client: PoolClient, check: Check, flappingCooldownMinutes: number) {
  const result = await client.query(
    `SELECT status FROM check_results WHERE check_id = $1 ORDER BY received_at DESC, id DESC LIMIT 100`,
    [check.id],
  );
  const rows = result.rows as Array<{ status: "ok" | "fail" | "unknown" }>;
  const failures = rows.findIndex((row) => row.status !== "fail");
  const successes = rows.findIndex((row) => row.status !== "ok");
  const consecutiveFailures = failures === -1 ? rows.length : failures;
  const consecutiveSuccesses = successes === -1 ? rows.length : successes;
  const active = await client.query("SELECT id FROM incidents WHERE check_id = $1 AND status IN ('open', 'acknowledged') LIMIT 1", [check.id]);

  if (consecutiveFailures >= check.failureThreshold && active.rowCount === 0) {
    // F04: a snoozed check opens no incident (results are still recorded); once the snooze expires the next evaluation opens it normally.
    if (await checkSnoozed(client, check.id)) return;
    const maintenanceWindowId = await activeMaintenanceWindow(client, check);
    if (maintenanceWindowId) {
      await client.query(
        `INSERT INTO maintenance_suppressions (maintenance_window_id, check_id, consecutive_failures)
         VALUES ($1, $2, $3)
         ON CONFLICT (maintenance_window_id, check_id) DO UPDATE SET consecutive_failures = $3, last_suppressed_at = now()`,
        [maintenanceWindowId, check.id, consecutiveFailures],
      );
      return;
    }

    const incident = await client.query(
      `INSERT INTO incidents (check_id, severity, summary) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`,
      [check.id, check.severity, failureSummary(check, consecutiveFailures)],
    );
    if (incident.rowCount === 0) return; // another evaluator opened it first: no duplicate incident
    const incidentId = incident.rows[0].id as string;
    await announceTransition(client, check, "failed", failureSummary(check, consecutiveFailures));
    // The dashboard row is an in-app record, not a delivery: it is 'sent' immediately.
    await client.query(
      `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, status, sent_at)
       VALUES ($1, 'dashboard', 'failure', $2, 'sent', now()) ON CONFLICT DO NOTHING`,
      [incidentId, `dashboard:failure:${incidentId}`],
    );
    const holdUntil = await flappingHoldUntil(client, check, flappingCooldownMinutes);
    await client.query(
      `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, next_attempt_at)
       VALUES ($1, 'teams', 'failure', $2, COALESCE($4::timestamptz, now())), ($1, 'smtp', 'failure', $3, COALESCE($4::timestamptz, now())) ON CONFLICT DO NOTHING`,
      [incidentId, `teams:failure:${incidentId}`, `smtp:failure:${incidentId}`, holdUntil],
    );
    if ((await optionalChannels(client)).powerAutomate) {
      await client.query(
        `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, next_attempt_at)
         VALUES ($1, 'power_automate', 'failure', $2, COALESCE($3::timestamptz, now())) ON CONFLICT DO NOTHING`,
        [incidentId, `power_automate:failure:${incidentId}`, holdUntil],
      );
    }
  } else if (consecutiveSuccesses >= check.recoveryThreshold && active.rowCount === 1) {
    const incidentId = active.rows[0].id as string;
    // The worker resolved it because the check recovered: that is an AUTO resolution (a human resolving it goes through the API, which sets auto_resolved = false).
    const resolved = await client.query("UPDATE incidents SET status = 'resolved', resolved_at = now(), auto_resolved = true WHERE id = $1 AND status IN ('open', 'acknowledged')", [incidentId]);
    if (resolved.rowCount === 0) return;
    await announceTransition(client, check, "recovered", null);
    // Deterministic keys: exactly one recovery notification per incident per channel, however often this runs.
    await client.query(
      `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, status, sent_at)
       VALUES ($1, 'dashboard', 'recovery', $2, 'sent', now()) ON CONFLICT DO NOTHING`,
      [incidentId, `dashboard:recovery:${incidentId}`],
    );
    // A recovery notice is only meaningful on a channel that actually announced the failure; otherwise a flapper
    // (failure notice deferred/skipped, then resolved) would page "Recovery" with no matching "Incident".
    await client.query(
      `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key)
       SELECT $1::uuid, f.channel, 'recovery', f.channel || ':recovery:' || $1::uuid::text
       FROM notifications f WHERE f.incident_id = $1::uuid AND f.event_type = 'failure' AND f.status = 'sent' AND f.channel IN ('teams', 'smtp', 'power_automate')
       ON CONFLICT DO NOTHING`,
      [incidentId],
    );
  }
}


/** Incidents nobody has acknowledged after escalationAfterMinutes get ONE escalation notification
 * queued. escalated_at is NOT set here: it is set by the notifier only when the escalation message
 * is actually delivered (see markSent), so an unconfigured or failing escalation channel is visible
 * instead of looking "done". The unique idempotency key guarantees a single escalation row. */
export async function queueEscalations(client: PoolClient, escalationAfterMinutes: number) {
  if (!(await optionalChannels(client)).escalation) return; // Escalation is switched off: nothing is queued
  await client.query(
    `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key)
     SELECT i.id, 'teams', 'escalation', 'teams:escalation:' || i.id
     FROM incidents i
     JOIN checks c ON c.id = i.check_id AND c.archived_at IS NULL AND c.enabled = true AND c.paused_at IS NULL
       AND (c.snoozed_until IS NULL OR c.snoozed_until <= now()) -- F04: a snoozed check's incident does not escalate
     WHERE i.status = 'open' AND i.escalated_at IS NULL
       AND i.opened_at < now() - ($1 || ' minutes')::interval
       -- never escalate ahead of a failure notice that is still deferred (flapping hold) or waiting to be sent
       AND NOT EXISTS (SELECT 1 FROM notifications f WHERE f.incident_id = i.id AND f.event_type = 'failure' AND f.status IN ('pending', 'retrying', 'sending') AND f.next_attempt_at > now())
     ON CONFLICT DO NOTHING`,
    [escalationAfterMinutes],
  );
}

export async function queueReminders(client: PoolClient, repeatMinutes: number) {
  if (!repeatMinutes || repeatMinutes <= 0) return;

  const due = await client.query(
    `SELECT i.id FROM incidents i
     JOIN checks c ON c.id = i.check_id AND c.archived_at IS NULL AND c.enabled = true AND c.paused_at IS NULL
       AND (c.snoozed_until IS NULL OR c.snoozed_until <= now()) -- F04: no reminders while the check is snoozed
     WHERE i.status IN ('open', 'acknowledged')
       AND NOT EXISTS (
         -- anything queued or delivered inside the window counts (so a brand-new incident, a deferred or retrying
         -- failure notice does not also get a "Still open" reminder); skipped/exhausted rows do not suppress.
         SELECT 1 FROM notifications n
         WHERE n.incident_id = i.id AND n.channel IN ('teams', 'smtp', 'power_automate')
           AND n.status IN ('pending', 'retrying', 'sending', 'sent')
           AND n.created_at > now() - ($1 || ' minutes')::interval
       )`,
    [repeatMinutes],
  );
  const bucket = Math.floor(Date.now() / (repeatMinutes * 60_000));
  const optional = await optionalChannels(client);
  for (const row of due.rows as Array<{ id: string }>) {
    await client.query(
      `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key)
       VALUES ($1, 'teams', 'reminder', $2), ($1, 'smtp', 'reminder', $3)
       ON CONFLICT DO NOTHING`,
      [row.id, `teams:reminder:${row.id}:${bucket}`, `smtp:reminder:${row.id}:${bucket}`],
    );
    if (optional.powerAutomate) {
      await client.query(
        `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key) VALUES ($1, 'power_automate', 'reminder', $2) ON CONFLICT DO NOTHING`,
        [row.id, `power_automate:reminder:${row.id}:${bucket}`],
      );
    }
  }
}


/** Writes the real-time feed entries for an incident opening/closing: incident.created | incident.auto_resolved, plus service./docker. failed|recovered. */
async function announceTransition(client: PoolClient, check: Check, kind: "failed" | "recovered", summary: string | null) {
  const image = check.checkType === "docker_container" && check.serverId
    ? (await client.query("SELECT image FROM server_docker_containers WHERE server_id = $1 AND name = $2", [check.serverId, check.config.container])).rows[0]?.image ?? null : null;
  const category = checkCategory(check.checkType, check.name, check.config, image);
  const component = componentName(check.checkType, check.name, check.config);
  const title = `${issueLabel(check.checkType, category)}: ${component}`;
  let detail = summary;
  if (kind === "failed") {
    const latest = await client.query("SELECT detail FROM check_results WHERE check_id = $1 AND status = 'fail' ORDER BY received_at DESC LIMIT 1", [check.id]);
    detail = failureSummaryLine(failureDetails(latest.rows[0]?.detail)) ?? summary;
  }
  await recordEvent(client, { type: kind === "failed" ? "incident.created" : "incident.auto_resolved", serverId: check.serverId, subject: title, detail: kind === "failed" ? detail : "Check recovered" }, true);
  const prefix = flipEventPrefix(check.checkType);
  if (prefix) await recordEvent(client, { type: `${prefix}.${kind === "failed" ? "failed" : "recovered"}` as "service.failed", serverId: check.serverId, subject: component, detail: kind === "failed" ? detail : "Back to normal" }, true);
}

/** Emits "server.health_changed" once per transition. Health mirrors the API (src/lib/server-summary.ts computeHealth): pending/never-seen = unknown,
 * silent agent = unhealthy, any ACTIVE non-heartbeat check whose latest result failed = unhealthy, else healthy. The first value seen is stored silently. */
export async function sweepServerHealth(client: PoolClient) {
  const changed = await client.query(
    `WITH h AS (
       SELECT s.id, s.display_name, s.last_health AS old,
         CASE WHEN s.last_heartbeat IS NULL OR s.status = 'pending' THEN 'unknown'
              WHEN s.last_heartbeat < now() - make_interval(secs => $1) THEN 'unhealthy'
              WHEN EXISTS (SELECT 1 FROM checks c JOIN LATERAL (SELECT status FROM check_results r WHERE r.check_id = c.id ORDER BY received_at DESC LIMIT 1) l ON true
                           WHERE c.server_id = s.id AND c.archived_at IS NULL AND c.enabled = true AND c.paused_at IS NULL AND c.check_type <> 'agent_heartbeat' AND l.status = 'fail') THEN 'unhealthy'
              ELSE 'healthy' END AS new
       FROM servers s WHERE s.revoked_at IS NULL)
     UPDATE servers s SET last_health = h.new FROM h WHERE s.id = h.id AND s.last_health IS DISTINCT FROM h.new RETURNING s.id, h.display_name, h.old, h.new`,
    [agentOfflineTimeoutMs / 1000],
  );
  for (const row of changed.rows as Array<{ id: string; display_name: string; old: string | null; new: string }>) {
    if (row.old === null) continue;
    await recordEvent(client, { type: "server.health_changed", serverId: row.id, subject: row.display_name, detail: `${row.old} -> ${row.new}` });
  }
}
