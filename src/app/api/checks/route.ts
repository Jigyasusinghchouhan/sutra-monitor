import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize, roleHas } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { encryptSecret } from "@/lib/secrets";
import { validateCheckConfig } from "@/lib/check-validation";
import { scrubApiFlowConfig } from "@/lib/api-flow-config";
import { parseReliability, RELIABILITY_DEFAULTS } from "@/lib/check-reliability";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { scrubSnmpSecrets, sealSnmpSecrets } from "@/lib/snmp-secrets";

/** config.authPasswordCiphertext never leaves this route — the client only ever sees whether
 * basic auth is configured, same pattern as every other encrypted secret in this app. */
function scrubConfig(config: Record<string, unknown> | null): Record<string, unknown> | null {
  config = scrubSnmpSecrets(config); // snmp_interfaces: community / privacy-password ciphertexts
  if (config && typeof config === "object" && Array.isArray((config as Record<string, unknown>).steps)) return scrubApiFlowConfig(config);
  if (!config || typeof config !== "object" || !("authPasswordCiphertext" in config)) return config;
  const { authPasswordCiphertext: _authPasswordCiphertext, ...rest } = config;
  return { ...rest, authConfigured: true };
}

export const runtime = "nodejs";

const checkTypes = new Set(["website", "ssl", "domain", "dns", "tcp", "heartbeat", "ping", "snmp", "systemd_service", "systemd_timer", "docker_container", "windows_service", "launchd_job", "api_flow", "snmp_interfaces"]);
const workerRunTypes = new Set(["website", "ssl", "domain", "dns", "tcp", "heartbeat", "ping", "snmp", "api_flow"]);

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const result = await db.query(`
        SELECT c.id, c.check_type AS "checkType", c.name, c.server_id AS "serverId", c.config,
           c.interval_sec AS "intervalSec", c.failure_threshold AS "failureThreshold",
           c.recovery_threshold AS "recoveryThreshold", c.severity, c.enabled, c.is_public AS "isPublic",
           c.retry_interval_sec AS "retryIntervalSec", c.confirmations, c.flap_cooldown_minutes AS "flapCooldownMinutes",
           c.last_ping_at AS "lastPingAt",
          s.display_name AS "serverName", s.hostname,
          latest.status AS "latestStatus", latest.received_at AS "lastObservedAt",
          latest.latency_ms AS "latencyMs", latest.detail AS "latestDetail"
    FROM checks c
    LEFT JOIN servers s ON s.id = c.server_id
        LEFT JOIN LATERAL (
          SELECT status, received_at, latency_ms, detail
          FROM check_results r WHERE r.check_id = c.id
          ORDER BY received_at DESC LIMIT 1
        ) latest ON true
    WHERE c.archived_at IS NULL
    ORDER BY c.created_at DESC
  `);
  const isAdmin = roleHas(authz.admin.role, "checks:write");
  // Request headers/body/basic-auth username routinely carry API keys — only admins who can edit
  // the check see them. Viewers get the monitoring-relevant parts of the config only.
  const checks = result.rows.map((row) => {
    const config = scrubConfig(row.config);
    if (isAdmin || !config) return { ...row, config };
    const { headers: _h, body: _b, authUsername: _u, username: _snmpUser, ...safe } = config as Record<string, unknown>;
    return { ...row, config: safe };
  });
  return NextResponse.json({ checks });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("checks:write"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const body = await request.json().catch(() => null);
  const checkType = typeof body?.checkType === "string" ? body.checkType : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const serverId = body?.serverId === null || typeof body?.serverId === "string" ? body.serverId : undefined;
  const severity = "critical";
  const intervalSec = Number(body?.intervalSec ?? 60);
  const failureThreshold = Number(body?.failureThreshold ?? (checkType === "heartbeat" ? 1 : 2));
  const recoveryThreshold = Number(body?.recoveryThreshold ?? 2);
  const config = body?.config;
  const isPublic = Boolean(body?.isPublic);

  if (!checkTypes.has(checkType) || !name || name.length > 120 || !Number.isInteger(intervalSec) || intervalSec < 5 || !Number.isInteger(failureThreshold) || failureThreshold < 1 || !Number.isInteger(recoveryThreshold) || recoveryThreshold < 1 || !config || typeof config !== "object" || Array.isArray(config)) {
    return NextResponse.json({ error: "Invalid check configuration." }, { status: 400 });
  }
  if ((workerRunTypes.has(checkType) && serverId !== null) || (!workerRunTypes.has(checkType) && typeof serverId !== "string")) {
    return NextResponse.json({ error: "Website/SSL checks are worker-run; agent checks require a server." }, { status: 400 });
  }

  const reliability = parseReliability(body);
  if (!reliability.ok) return NextResponse.json({ error: reliability.error }, { status: 400 });
  const rel = { ...RELIABILITY_DEFAULTS, ...reliability.values };
  if (checkType === "heartbeat" && intervalSec < 30) return NextResponse.json({ error: "A heartbeat's expected check-in period must be at least 30 seconds." }, { status: 400 });

  const validated = await validateCheckConfig(checkType, config);
  if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 });
  const finalConfig = { ...validated.config } as Record<string, unknown>;
  if (typeof finalConfig.authPassword === "string") {
    if (finalConfig.authPassword) finalConfig.authPasswordCiphertext = encryptSecret(finalConfig.authPassword);
    delete finalConfig.authPassword;
  }
  sealSnmpSecrets(checkType, finalConfig); // SNMP community / v3 privacy password

  // Heartbeat checks get a one-time secret URL token; only its SHA-256 is stored, so it is shown exactly once.
  const heartbeatToken = checkType === "heartbeat" ? createSecret() : null;

  const result = await db.query(
    `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity, is_public,
                          retry_interval_sec, confirmations, flap_cooldown_minutes, heartbeat_token_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id, check_type AS "checkType", name, server_id AS "serverId", config,
       interval_sec AS "intervalSec", failure_threshold AS "failureThreshold",
       recovery_threshold AS "recoveryThreshold", severity, enabled, is_public AS "isPublic",
       retry_interval_sec AS "retryIntervalSec", confirmations, flap_cooldown_minutes AS "flapCooldownMinutes"`,
    [checkType, name, serverId, JSON.stringify(finalConfig), intervalSec, failureThreshold, recoveryThreshold, severity, isPublic,
      rel.retryIntervalSec, rel.confirmations, rel.flapCooldownMinutes, heartbeatToken ? hashSecret(heartbeatToken) : null],
  );

  await logAudit({ actorId: admin.id, action: "check.create", targetType: "check", targetId: result.rows[0].id, detail: { name, checkType, ...(heartbeatToken ? { heartbeatTokenIssued: true } : {}) } });

  return NextResponse.json({ check: { ...result.rows[0], config: scrubConfig(result.rows[0].config) }, ...(heartbeatToken ? { heartbeatToken } : {}) }, { status: 201 });
}
