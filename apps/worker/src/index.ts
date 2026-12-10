import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client, Pool, PoolClient } from "pg";
import { processNotifications } from "./notifications.js";
import { runSubscriberAlerts } from "./subscriptions.js"; // F14 per-person alerts
import { applyRetention, maintainPartitions, rollupHourly } from "./maintenance.js";
import { applyMetricsRetention } from "./custom-metrics-maintenance.js";
import { applyLogRetention, maintainLogPartitions } from "./logs-maintenance.js";
import { deadmanConfigured, pingDeadman } from "./deadman.js";
import { runPostureCheck } from "./ops-posture.js";
import { runAlertRules } from "./alert-rules.js";
import { syncTickets } from "./ticketing.js";
import { runReportSchedules } from "./report-schedules.js";
import { runK8sChecks } from "./k8s-checks.js";
import { sslProbe } from "./ssl-probe.js";
import { snmpInterfacesProbe } from "./snmp-interfaces.js";
import { dnsProbe, domainProbe, effectiveIntervalSec, heartbeatProbe, probeWithConfirmation, tcpProbe, type ProbeResult } from "./extra-probes.js";
import { pingProbe, snmpProbe } from "./network-probes.js";
import { decryptSecret } from "./secrets.js";
import { apiFlowProbe } from "./api-flow.js";
import { applyLocationQuorum, pruneProbeResults } from "./probe-locations.js";
import { safeFetch, TargetBlockedError } from "./safe-fetch.js";
import { queueEscalations, queueReminders, agentHeartbeatProbe, agentOfflineTimeoutMs, evaluateIncident, resolveOrphanedIncidents, sweepServerHealth, sweepServerStatuses, syncAgentHeartbeatChecks, type Check } from "./incidents.js";
export type { Check } from "./incidents.js";
export { evaluateIncident } from "./incidents.js";
// syncAwsChecks (aws-sync.ts) is intentionally not called — AWS check
// auto-creation is disabled on request. Agent-heartbeat checks ARE created automatically (one per live server):
// that is the dead-agent detector (see incidents.ts), required so a silent agent can never look healthy. The AWS Servers page is unaffected — they read live data
// directly, not through the checks table. Left defined, not deleted, in case this is re-enabled.
import { syncAwsChecks } from "./aws-sync.js";

/** RDS presents a cert chained to Amazon's own CA, not a public one — the global bundle (works
 * across every region) lets us verify it instead of running with rejectUnauthorized: false. Falls
 * back to the old permissive mode if the bundle isn't present rather than refusing to start. */
function loadDatabaseSsl() {
  try {
    const ca = readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8");
    return { ca, rejectUnauthorized: true };
  } catch {
    if (process.env.NODE_ENV === "production" && process.env.DB_ALLOW_UNVERIFIED_TLS !== "true") {
      throw new Error("certs/rds-global-bundle.pem is missing: refusing to connect to the database without verifying its certificate (set DB_ALLOW_UNVERIFIED_TLS=true to override knowingly).");
    }
    console.warn("certs/rds-global-bundle.pem not found — using rejectUnauthorized: false for the DB connection (non-production only)");
    return { rejectUnauthorized: false };
  }
}

const connectionConfig = process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL }
  : {
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT ?? 5432),
      user: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_DATABASE,
      ssl: loadDatabaseSsl(),
    };

const poolSettings = {
  max: Number(process.env.DB_MAX_CONNECTION ?? 8),
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  // A hung query must fail loudly instead of wedging the cycle (and the connection) forever.
  statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS ?? 30_000),
  idle_in_transaction_session_timeout: 60_000,
  application_name: "monitor-worker",
};
const pool = new Pool({ ...connectionConfig, ...poolSettings });
// An idle client dying (RDS failover, network drop) emits 'error'; unhandled it kills the process silently.
pool.on("error", (error) => console.error(JSON.stringify({ event: "pool_error", error: error.message })));
const intervalMs = Number(process.env.MONITOR_WORKER_INTERVAL_MS ?? 5_000);
const externalSyncIntervalMs = Number(process.env.MONITOR_EXTERNAL_SYNC_INTERVAL_MS ?? 60_000);

/** Accepts Uptime-Kuma-style status specs: single codes, comma-separated lists, and ranges
 * ("200-299"), e.g. "200-299,301,302". Falls back to an old check's exact-match `expectedStatus`
 * for backward compatibility, then to the 2xx range if neither is configured. */
function statusCodeChecker(check: Check): (code: number) => boolean {
  const spec = check.config.acceptedStatusCodes as string | undefined;
  if (!spec) {
    const expectedStatus = check.config.expectedStatus as number | undefined;
    if (expectedStatus) return (code) => code === expectedStatus;
  }
  const ranges = (spec ?? "200-299")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const rangeMatch = part.match(/^(\d{3})-(\d{3})$/);
      if (rangeMatch) return [Number(rangeMatch[1]), Number(rangeMatch[2])] as const;
      const single = Number(part);
      return [single, single] as const;
    });
  return (code: number) => ranges.some(([min, max]) => code >= min && code <= max);
}

/** Simple dot/bracket path getter ("data.items[0].status") — enough for the common "assert a field
 * in the JSON response" case without pulling in a full JSONPath library for one use. */
function getJsonPath(value: unknown, path: string): unknown {
  const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let current = value;
  for (const part of parts) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

const workerSslCache = new Map<string, { data: Record<string, unknown>; expiresAt: number }>();

async function websiteProbe(check: Check) {
  const url = check.config.url as string | undefined;
  if (!url) return { status: "unknown", detail: { error: "Website URL is missing" } } as const;

  const method = ((check.config.method as string | undefined) ?? "GET").toUpperCase();
  const headers: Record<string, string> = { ...((check.config.headers as Record<string, string> | undefined) ?? {}) };
  const requestBody = typeof check.config.body === "string" && check.config.body.length > 0 ? check.config.body : undefined;
  const authUsername = check.config.authUsername as string | undefined;
  if (authUsername) {
    const authPassword = decryptSecret((check.config.authPasswordCiphertext as string | undefined) ?? null) ?? "";
    headers.Authorization = `Basic ${Buffer.from(`${authUsername}:${authPassword}`).toString("base64")}`;
  }
  const keyword = check.config.keyword as string | undefined;
  const keywordType = (check.config.keywordType as string | undefined) ?? "contains";
  const jsonPath = check.config.jsonPath as string | undefined;
  const jsonExpectedValue = check.config.jsonExpectedValue as string | undefined;
  // Clamp: a stored timeout must never let one probe stall the (sequential) worker cycle.
  const timeoutMs = Math.min(Math.max(Number(check.config.timeoutMs ?? 10_000) || 10_000, 1_000), 30_000);

  const started = Date.now();
  try {
    // All network policy (protocol/IP allowlist, DNS-rebinding guard, per-hop redirect validation,
    // size cap, deadline) lives in safeFetch — never call fetch() directly on a monitored target.
    const response = await safeFetch(url, {
      method, headers, body: requestBody,
      followRedirects: check.config.followRedirects !== false,
      ignoreTlsErrors: Boolean(check.config.ignoreTlsErrors),
      timeoutMs,
      readBody: Boolean(keyword) || Boolean(jsonPath),
    });

    const statusOk = statusCodeChecker(check)(response.status);
    let keywordMatches = true;
    if (keyword) {
      const contains = response.bodyText.includes(keyword);
      keywordMatches = keywordType === "not_contains" ? !contains : contains;
    }

    let jsonMatches = true;
    let jsonActualValue: unknown;
    if (jsonPath) {
      try {
        jsonActualValue = getJsonPath(JSON.parse(response.bodyText), jsonPath);
        jsonMatches = jsonExpectedValue === undefined || jsonExpectedValue === "" || String(jsonActualValue) === jsonExpectedValue;
      } catch {
        jsonMatches = false;
      }
    }

    let sslInfo: Record<string, unknown> | null = null;
    if (url.startsWith("https://")) {
      try {
        const u = new URL(url);
        const host = u.hostname;
        const port = u.port ? Number(u.port) : 443;
        const cacheKey = `${host}:${port}`;
        const hit = workerSslCache.get(cacheKey);
        if (hit && hit.expiresAt > Date.now()) {
          sslInfo = hit.data;
        } else {
          const probe = await sslProbe({
            id: check.id,
            config: { hostname: host, port },
          } as unknown as Check);
          if (probe.detail && typeof probe.detail === "object" && !("error" in probe.detail)) {
            sslInfo = probe.detail;
            workerSslCache.set(cacheKey, { data: sslInfo, expiresAt: Date.now() + 60 * 60 * 1000 });
          }
        }
      } catch {
        // Non-fatal for website probe
      }
    }

    return {
      status: statusOk && keywordMatches && jsonMatches ? "ok" : "fail",
      latencyMs: Date.now() - started,
      detail: {
        statusCode: response.status,
        ...(response.redirects > 0 ? { redirects: response.redirects } : {}),
        ...(response.bodyTruncated ? { bodyTruncated: true } : {}),
        ...(keyword ? { keywordMatches } : {}),
        // Bounded: the value comes from the remote response and is stored/returned to the UI.
        ...(jsonPath ? { jsonPath, jsonActualValue: typeof jsonActualValue === "string" ? jsonActualValue.slice(0, 200) : jsonActualValue, jsonMatches } : {}),
        ...(sslInfo ? { ssl: sslInfo } : {}),
      },
    } as const;
  } catch (error) {
    const blocked = error instanceof TargetBlockedError || (error as { code?: string }).code === "EBLOCKEDTARGET" || (error as { cause?: { code?: string } }).cause?.code === "EBLOCKEDTARGET";
    return { status: "fail", latencyMs: Date.now() - started, detail: { error: blocked ? "Target blocked by network policy (private/internal destination)" : error instanceof Error ? error.message : "Request failed" } } as const;
  }
}

/** De-duplicated insert: the (check, idempotency key) pair is claimed in check_result_keys by a PRIMARY KEY
 * in the SAME transaction as the result row, so a retry, restart or second worker cannot double-record. */
async function insertResult(client: PoolClient, check: Check, result: { status: "ok" | "fail" | "unknown"; latencyMs?: number; detail: Record<string, unknown> }) {
  const idempotencyKey = `worker:${check.id}:${Math.floor(Date.now() / Math.max(1000, check.intervalSec * 1000))}`;
  await client.query(
    `WITH fresh AS (INSERT INTO check_result_keys (check_id, idempotency_key) VALUES ($1, $5) ON CONFLICT DO NOTHING RETURNING 1)
     INSERT INTO check_results (check_id, status, latency_ms, detail, source, idempotency_key)
     SELECT $1, $2, $3, $4, 'worker', $5 FROM fresh`,
    [check.id, result.status, result.latencyMs ?? null, JSON.stringify(result.detail), idempotencyKey],
  );
}

let lastCycleAt: string | null = null;
let lastExternalSyncAt: string | null = null;
let lastCycleError: string | null = null;
let lastExternalSyncError: string | null = null;

/** Incidents still open after the configured repeat interval get a fresh reminder notification —
 * off by default (0 minutes). Looks at each channel's own last-sent time, so it self-paces even if
 * a channel briefly fails and catches up later. */
async function loadNotificationTuning(client: PoolClient): Promise<{ repeatMinutes: number; flappingCooldownMinutes: number; escalationAfterMinutes: number }> {
  const settings = await client.query("SELECT notification_repeat_minutes, flapping_cooldown_minutes, escalation_after_minutes FROM notification_settings WHERE id = true");
  return {
    repeatMinutes: settings.rows[0]?.notification_repeat_minutes ?? 0,
    flappingCooldownMinutes: settings.rows[0]?.flapping_cooldown_minutes ?? 0,
    escalationAfterMinutes: settings.rows[0]?.escalation_after_minutes ?? 15,
  };
}

/** Check types the worker itself probes (everything else is reported by agents, or is the agent-heartbeat check). */
const WORKER_RUN_TYPES = new Set(["website", "ssl", "domain", "dns", "tcp", "heartbeat", "api_flow", "snmp_interfaces", "ping", "snmp"]);

const lastEvaluatedResult = new Map<string, number>();
const evaluationFailures = new Map<string, number>(); // consecutive evaluation errors per check
const CHECK_CONCURRENCY = Number(process.env.MONITOR_CHECK_CONCURRENCY ?? 4);

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

/** Probe (network, no DB connection held) -> record result -> evaluate incident (one transaction). */
async function runCheck(check: Check, globalFlappingCooldownMinutes: number): Promise<boolean> {
  const flappingCooldownMinutes = check.flapCooldownMinutes ?? globalFlappingCooldownMinutes; // per-check override
  // A check runs only once its own interval has elapsed — not every worker tick — and the last-run
  // time comes from the DB, so a restart or a second worker cannot cause an immediate re-run.
  // A failing check that has not opened an incident yet is re-probed at its (shorter) retry interval; heartbeat checks are re-evaluated every ~30 s.
  const probeIntervalSec = effectiveIntervalSec(check, check.lastStatus, Boolean(check.hasActiveIncident));
  const dueForProbe = !check.lastProbedAt || (Date.now() - new Date(check.lastProbedAt).getTime()) >= probeIntervalSec * 1000;
  // The idempotency bucket must use the interval actually in force, or a fast retry would be de-duplicated away.
  const probed: Check = { ...check, intervalSec: probeIntervalSec };
  try {
    if (dueForProbe) {
      if (WORKER_RUN_TYPES.has(check.checkType)) {
        const client = await pool.connect();
        try {
          const run = async (): Promise<ProbeResult> => {
            switch (check.checkType) {
              case "website": return (await websiteProbe(check)) as ProbeResult;
              case "ssl": return await sslProbe(check);
              case "domain": return await domainProbe(check);
              case "dns": return await dnsProbe(check);
              case "tcp": return await tcpProbe(check);
              case "snmp_interfaces": return await snmpInterfacesProbe(client, check);
              case "api_flow": return await apiFlowProbe(check);
              case "ping": return await pingProbe(check);
              case "snmp": return await snmpProbe(check);
              default: return await heartbeatProbe(client, check);
            }
          };
          // Passive/slow-changing types are never re-confirmed: a missed ping or an expiry date does not flap.
          const confirmations = ["website", "ssl", "dns", "tcp", "api_flow", "ping", "snmp"].includes(check.checkType) ? (check.confirmations ?? 0) : 0;
          const primaryResult = await probeWithConfirmation(run, confirmations);
          // Multi-location: fold remote probe locations into one quorum verdict (no-op without assigned locations).
          let result = primaryResult;
          if (["website", "ssl", "dns", "tcp"].includes(check.checkType)) {
            try { result = await applyLocationQuorum(client, check, primaryResult); await pruneProbeResults(client); }
            catch (error) { console.error(JSON.stringify({ event: "probe_quorum_error", checkId: check.id, error: error instanceof Error ? error.message : "Unknown error" })); }
          }
          await insertResult(client, probed, result);
          await evaluateIncident(client, check, flappingCooldownMinutes);
        } finally { client.release(); }
        evaluationFailures.delete(check.id);
        return true;
      }
      if (check.checkType === "agent_heartbeat") {
        const client = await pool.connect();
        try {
          const result = await agentHeartbeatProbe(client, check);
          await insertResult(client, check, result);
          await evaluateIncident(client, check, flappingCooldownMinutes);
        } finally { client.release(); }
        evaluationFailures.delete(check.id);
        return true;
      }
    }
    // Agent-reported checks (systemd/docker/...) only need evaluating when a NEW result has arrived since the last
    // time we looked (the evaluation is a pure function of the check's results). This turns ~135 evaluation
    // transactions every cycle into the handful that actually have news. The map is in-memory: after a restart
    // every check is evaluated once, which is exactly what we want.
    if (!WORKER_RUN_TYPES.has(check.checkType) && check.checkType !== "agent_heartbeat") {
      const marker = check.lastProbedAt ? new Date(check.lastProbedAt).getTime() : 0;
      if (lastEvaluatedResult.get(check.id) === marker) return false;
      const client = await pool.connect();
      try { await evaluateIncident(client, check, flappingCooldownMinutes); } finally { client.release(); }
      lastEvaluatedResult.set(check.id, marker); // only after a successful evaluation, so a failure is retried next cycle
      evaluationFailures.delete(check.id);
      return true;
    }
    return false;
  } catch (error) {
    console.error(JSON.stringify({ event: "check_evaluation_error", checkId: check.id, checkName: check.name, error: error instanceof Error ? error.message : "Unknown error" }));
    evaluationFailures.set(check.id, (evaluationFailures.get(check.id) ?? 0) + 1);
    return false;
  }
}

/** One check's failure (a bad config, a transient DB hiccup) must never stop the rest of the fleet from being evaluated. */
async function runCycle() {
  const client = await pool.connect();
  let checks: Check[] = [];
  let tuning: Awaited<ReturnType<typeof loadNotificationTuning>>;
  try {
    tuning = await loadNotificationTuning(client);
    await syncAgentHeartbeatChecks(client);
    await resolveOrphanedIncidents(client);
    await sweepServerStatuses(client);
    const result = await client.query(
      `SELECT c.id, c.check_type AS "checkType", c.name, c.config, c.server_id AS "serverId", c.interval_sec AS "intervalSec",
              c.failure_threshold AS "failureThreshold", c.recovery_threshold AS "recoveryThreshold", c.severity,
              c.retry_interval_sec AS "retryIntervalSec", c.confirmations, c.flap_cooldown_minutes AS "flapCooldownMinutes",
              latest.received_at AS "lastProbedAt", latest.status AS "lastStatus",
              EXISTS (SELECT 1 FROM incidents i WHERE i.check_id = c.id AND i.status IN ('open', 'acknowledged')) AS "hasActiveIncident"
       FROM checks c
       LEFT JOIN LATERAL (SELECT received_at, status FROM check_results r WHERE r.check_id = c.id ORDER BY received_at DESC LIMIT 1) latest ON true
       WHERE c.enabled = true AND c.paused_at IS NULL AND c.archived_at IS NULL`,
    );
    checks = result.rows as Check[];
  } finally {
    client.release();
  }

  let evaluated = 0;
  await mapLimit(checks, CHECK_CONCURRENCY, async (check) => { if (await runCheck(check, tuning.flappingCooldownMinutes)) evaluated += 1; });

  // A check that cannot be evaluated is a blind spot: surface it (system alert) instead of only logging it.
  const stuck = [...evaluationFailures.entries()].filter(([, n]) => n >= 5).length;
  await pool.query(stuck > 0
    ? `INSERT INTO system_alerts (kind, message, detail) VALUES ('check_evaluation_failing', $1, $2) ON CONFLICT (kind) WHERE resolved_at IS NULL DO UPDATE SET message = EXCLUDED.message, detail = EXCLUDED.detail`
    : `UPDATE system_alerts SET resolved_at = now() WHERE kind = 'check_evaluation_failing' AND resolved_at IS NULL AND $1::text IS NOT NULL AND $2::text IS NOT NULL`,
    [`${stuck} check(s) could not be evaluated for 5+ consecutive cycles — they are NOT being monitored. See worker logs (check_evaluation_error).`, JSON.stringify({ stuck })]).catch(() => undefined);

  const tail = await pool.connect();
  try {
    // Order matters for alert latency: every incident was opened above (evaluate), its notifications are queued with
    // next_attempt_at = now(), and processNotifications below delivers them in THIS cycle — no extra wait.
    await sweepServerHealth(tail).catch((error) => console.error(JSON.stringify({ event: "server_health_sweep_error", error: error instanceof Error ? error.message : "Unknown error" })));
    await queueReminders(tail, tuning.repeatMinutes);
    await queueEscalations(tail, tuning.escalationAfterMinutes);
    await processNotifications(tail);
    await runSubscriberAlerts(tail); // F14: fan out to matching subscribers + deliver personal rows (never throws)
  } finally {
    tail.release();
  }
  lastCycleAt = new Date().toISOString();
  lastCycleError = null;
  console.log(JSON.stringify({ event: "worker_cycle", checks: checks.length, evaluated, at: lastCycleAt }));
}

/** AWS sync: a source being unreachable must not stop already-healthy checks from still being evaluated and notified. */
async function runExternalSync() {
  const client = await pool.connect();
  try {
    const tuning = await loadNotificationTuning(client);
    let awsChecks: Check[] = [];
    try {
      awsChecks = await syncAwsChecks(client);
    } catch (error) {
      console.error(JSON.stringify({ event: "aws_sync_error", error: error instanceof Error ? error.message : "Unknown error" }));
    }
    for (const check of awsChecks) {
      try {
        await evaluateIncident(client, check, tuning.flappingCooldownMinutes);
      } catch (error) {
        console.error(JSON.stringify({ event: "check_evaluation_error", checkId: check.id, checkName: check.name, error: error instanceof Error ? error.message : "Unknown error" }));
      }
    }
    await processNotifications(client);
    lastExternalSyncAt = new Date().toISOString();
    lastExternalSyncError = null;
    console.log(JSON.stringify({ event: "external_sync", aws: awsChecks.length, at: lastExternalSyncAt }));
  } catch (error) {
    lastExternalSyncError = error instanceof Error ? error.message : "Unknown error";
    console.error(JSON.stringify({ event: "external_sync_error", error: lastExternalSyncError }));
  } finally {
    client.release();
  }
}

// Fixed arbitrary key identifying "the Monitor worker" as a class of process — any second
// instance trying to start (a stray manual run, a duplicate scheduled task) backs off instead
// of running side by side with the first and double-firing checks/notifications.
const WORKER_LOCK_KEY = 847_291_003;

let lockClient: Client | null = null;

async function acquireSingleInstanceLock(): Promise<boolean> {
  // A dedicated Client, not a Pool client: this connection is held open for the life of the process.
  // Postgres releases the (session-scoped) advisory lock automatically whenever it closes, including
  // on a crash. If the connection is lost WE lose the lock, so any error/close here is fatal: another
  // worker could be starting right now, and continuing would risk two workers double-firing.
  const client = new Client({ ...connectionConfig, application_name: "monitor-worker-lock", keepAlive: true });
  client.on("error", (error) => fatal("lock_connection_error", error));
  client.on("end", () => { if (!shuttingDown) fatal("lock_connection_closed", new Error("advisory-lock connection closed")); });
  await client.connect();
  const result = await client.query("SELECT pg_try_advisory_lock($1) AS locked", [WORKER_LOCK_KEY]);
  if (!result.rows[0].locked) {
    await client.end().catch(() => undefined);
    return false;
  }
  lockClient = client;
  return true;
}

/** Periodic proof that we still hold the lock (a dead connection throws; a lost lock reports false). */
async function verifyLock() {
  if (!lockClient) return;
  const held = await lockClient.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND objid = $1", [WORKER_LOCK_KEY]);
  if (held.rows[0].n < 1) fatal("lock_lost", new Error("advisory lock no longer held"));
}

let shuttingDown = false;
function fatal(event: string, error: Error): never {
  console.error(JSON.stringify({ event, error: error.message, action: "exiting so the supervisor restarts a clean worker" }));
  process.exit(1);
}

/** Liveness file for the container healthcheck: only refreshed while evaluation cycles are actually completing,
 * so a wedged worker (not just a dead process) turns the container "unhealthy". */
function touchLivenessFile() {
  if (lastCycleAt && Date.now() - new Date(lastCycleAt).getTime() < 120_000) {
    try { writeFileSync(process.env.WORKER_LIVENESS_FILE ?? "/tmp/worker-alive", String(Date.now())); } catch { /* read-only fs in tests */ }
  }
}

async function writeHealth() {
  touchLivenessFile();
  try {
    await pool.query(
      `INSERT INTO worker_health (id, pid, started_at, last_cycle_at, last_cycle_error, last_external_sync_at, last_external_sync_error, updated_at)
       VALUES (true, $1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (id) DO UPDATE SET pid = $1, last_cycle_at = $3, last_cycle_error = $4, last_external_sync_at = $5, last_external_sync_error = $6, updated_at = now()`,
      [process.pid, startedAt, lastCycleAt, lastCycleError, lastExternalSyncAt, lastExternalSyncError],
    );
  } catch (error) {
    console.error(JSON.stringify({ event: "worker_health_write_error", error: error instanceof Error ? error.message : "Unknown error" }));
  }
}

const startedAt = new Date().toISOString();

async function raiseMaintenanceAlert(kind: string, error: unknown) {
  const message = error instanceof Error ? error.message : "Unknown error";
  console.error(JSON.stringify({ event: `${kind}_error`, error: message }));
  await pool.query(
    `INSERT INTO system_alerts (kind, message, detail) VALUES ($1, $2, $3) ON CONFLICT (kind) WHERE resolved_at IS NULL DO UPDATE SET message = EXCLUDED.message, detail = EXCLUDED.detail`,
    [kind, `Background maintenance task "${kind}" is failing: ${message.slice(0, 200)}`, JSON.stringify({ at: new Date().toISOString() })],
  ).catch(() => undefined);
}
async function clearMaintenanceAlert(kind: string) {
  await pool.query("UPDATE system_alerts SET resolved_at = now() WHERE kind = $1 AND resolved_at IS NULL", [kind]).catch(() => undefined);
}

async function runMaintenanceTask(kind: string, fn: () => Promise<unknown>) {
  try {
    const result = await fn();
    await clearMaintenanceAlert(kind);
    console.log(JSON.stringify({ event: kind, result }));
  } catch (error) {
    await raiseMaintenanceAlert(kind, error); // never a silent failure: log + visible system alert
  }
}

function sleep(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }

/** Self-rescheduling loop: the next run starts only after the previous one finished, so cycles can
 * never overlap. A run that exceeds hardLimitMs means something is hung beyond every inner timeout:
 * exit and let the supervisor restart us rather than limp along half-working. */
let busyLoops = 0;
async function loop(name: string, intervalMs: number, hardLimitMs: number, fn: () => Promise<void>, onError?: (message: string) => void) {
  while (!shuttingDown) {
    busyLoops += 1;
    const started = Date.now();
    const watchdog = setTimeout(() => fatal("loop_hung", new Error(`${name} exceeded ${hardLimitMs}ms`)), hardLimitMs);
    try {
      await fn();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      onError?.(message);
      console.error(JSON.stringify({ event: `${name}_error`, error: message }));
    } finally {
      clearTimeout(watchdog);
      busyLoops -= 1;
    }
    await sleep(Math.max(250, intervalMs - (Date.now() - started)));
  }
}

async function main() {
  process.on("uncaughtException", (error) => fatal("uncaught_exception", error));
  process.on("unhandledRejection", (reason) => fatal("unhandled_rejection", reason instanceof Error ? reason : new Error(String(reason))));
  const stop = (signal: string) => {
    console.log(JSON.stringify({ event: "worker_shutdown", signal }));
    shuttingDown = true;
    // Let in-flight work finish (poll until every loop is idle, max 15 s), then close connections and exit cleanly.
    // Anything still 'sending' keeps its lease and is recovered by the next worker.
    const started = Date.now();
    const timer = setInterval(() => {
      if (busyLoops <= 0 || Date.now() - started > 15_000) {
        clearInterval(timer);
        void Promise.allSettled([pool.end(), lockClient?.end()]).finally(() => process.exit(0));
      }
    }, 250);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  const acquired = await acquireSingleInstanceLock();
  if (!acquired) {
    console.error(JSON.stringify({ event: "worker_start_error", error: "Another worker instance already holds the lock — exiting instead of running a duplicate." }));
    process.exitCode = 1;
    return;
  }

  void loop("lock_verify", 15_000, 30_000, verifyLock);
  void loop("worker_health", 10_000, 30_000, writeHealth);
  void loop("maintenance_partitions", 60 * 60_000, 10 * 60_000, () => runMaintenanceTask("maintenance_partitions", () => maintainPartitions(pool)));
  void loop("maintenance_rollup", 60_000, 10 * 60_000, () => runMaintenanceTask("maintenance_rollup", () => rollupHourly(pool)));
  void loop("maintenance_retention", 6 * 60 * 60_000, 60 * 60_000, () => runMaintenanceTask("maintenance_retention", () => applyRetention(pool)));
  void loop("maintenance_metrics_retention", 6 * 60 * 60_000, 60 * 60_000, () => runMaintenanceTask("maintenance_metrics_retention", () => applyMetricsRetention(pool)));
  void loop("maintenance_log_partitions", 60 * 60_000, 10 * 60_000, () => runMaintenanceTask("maintenance_log_partitions", () => maintainLogPartitions(pool)));
  void loop("maintenance_log_retention", 6 * 60 * 60_000, 60 * 60_000, () => runMaintenanceTask("maintenance_log_retention", () => applyLogRetention(pool)));
  void loop("k8s_checks", 30_000, 5 * 60_000, () => runMaintenanceTask("k8s_checks", async () => { const c = await pool.connect(); try { return await runK8sChecks(pool, (await loadNotificationTuning(c)).flappingCooldownMinutes); } finally { c.release(); } }));
  void loop("alert_rules", 30_000, 5 * 60_000, () => runMaintenanceTask("alert_rules", async () => { const c = await pool.connect(); try { return await runAlertRules(pool, (await loadNotificationTuning(c)).flappingCooldownMinutes); } finally { c.release(); } }));
  void loop("report_schedules", 30_000, 5 * 60_000, () => runMaintenanceTask("report_schedules", () => runReportSchedules(pool)));
  void loop("ticket_sync", 20_000, 5 * 60_000, () => runMaintenanceTask("ticket_sync", () => syncTickets(pool)));
  void loop("ops_posture", 5 * 60_000, 60_000, () => runMaintenanceTask("ops_posture", () => runPostureCheck(pool)));
  if (deadmanConfigured()) void loop("deadman", 60_000, 5 * 60_000, async () => { await runMaintenanceTask("deadman_ping", async () => { const r = await pingDeadman(pool); if (!r.pinged) throw new Error(`dead-man ping withheld: ${r.reason}`); return r; }); });
  else console.warn(JSON.stringify({ event: "deadman_disabled", note: "MONITOR_DEADMAN_URL is not set: there is no external signal if this whole host goes down" }));
  // runExternalSync (AWS check auto-creation) intentionally not scheduled — see note above.
  await loop("worker_cycle", intervalMs, 10 * 60_000, runCycle, (message) => { lastCycleError = message; });
}

main().catch((error: Error) => {
  console.error(JSON.stringify({ event: "worker_start_error", error: error.message }));
  process.exitCode = 1;
});
