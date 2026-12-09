import { db } from "@/lib/db";
import { componentName } from "@/lib/components";
import { checkCategory, resultMessage } from "@/lib/component-status";
import { checkStatus } from "@/lib/status";
import type { CheckDto, ChecksSummary } from "@/lib/api-types";
import type { WithSnooze } from "@/lib/features/f04-types";

export type CheckRow = CheckDto & WithSnooze & { configuredType: string; config: Record<string, unknown>; pausedAt: string | null; latestDetail: unknown; latestResult: string | null; disabledByCategory: boolean };

/** Every (non-archived, non-heartbeat) check of one server — or of all servers — as CheckDto plus the raw fields the
 * health calculation needs. The agent heartbeat check is internal: agent connectivity is reported as `agentStatus`. */
export async function loadChecks(opts: { serverId?: string; withHistory?: boolean } = {}): Promise<CheckRow[]> {
  const params: unknown[] = opts.serverId ? [opts.serverId] : [];
  const history = opts.withHistory
    ? `, (SELECT received_at FROM check_results x WHERE x.check_id = c.id AND x.status = 'ok' AND x.received_at > now() - interval '7 days' ORDER BY received_at DESC LIMIT 1) AS "lastSuccess",
       (SELECT received_at FROM check_results x WHERE x.check_id = c.id AND x.status = 'fail' AND x.received_at > now() - interval '7 days' ORDER BY received_at DESC LIMIT 1) AS "lastFailure"`
    : `, NULL::timestamptz AS "lastSuccess", NULL::timestamptz AS "lastFailure"`;
  const result = await db.query(`
    SELECT c.id, c.server_id AS "serverId", c.name, c.check_type AS "checkType",
           c.config - ARRAY['authPasswordCiphertext', 'authPassword', 'headers', 'body', 'authUsername'] AS config,
           c.enabled, c.paused_at AS "pausedAt", c.interval_sec AS "intervalSec", c.severity, c.disabled_by_category AS "disabledByCategory", c.snoozed_until AS "snoozedUntil",
           r.status AS "latestStatus", r.received_at AS "lastChecked", r.detail AS "latestDetail",
           EXISTS (SELECT 1 FROM incidents i WHERE i.check_id = c.id AND i.status IN ('open', 'acknowledged')) AS "hasOpenIncident",
           (SELECT d.image FROM server_docker_containers d WHERE d.server_id = c.server_id AND c.check_type = 'docker_container' AND d.name = c.config->>'container' LIMIT 1) AS image
           ${history}
    FROM checks c
    LEFT JOIN LATERAL (SELECT status, received_at, detail FROM check_results x WHERE x.check_id = c.id ORDER BY received_at DESC LIMIT 1) r ON true
    WHERE c.archived_at IS NULL AND c.server_id IS NOT NULL AND c.check_type <> 'agent_heartbeat' ${opts.serverId ? "AND c.server_id = $1" : ""}
    ORDER BY c.name`, params);
  return (result.rows as Array<Record<string, unknown>>).map((c) => {
    const config = c.config as Record<string, unknown>;
    const type = c.checkType as string;
    const target = componentName(type, c.name as string, config);
    const active = Boolean(c.enabled) && !c.pausedAt;
    const latest = (c.latestStatus as string | null) ?? null;
    const status = checkStatus(active, latest);
    return {
      id: c.id as string, serverId: c.serverId as string, name: c.name as string, checkType: type, target,
      category: checkCategory(type, c.name as string, config, c.image as string | null),
      status, enabled: active, frequencySec: Number(c.intervalSec),
      lastChecked: c.lastChecked as string | null, lastSuccess: c.lastSuccess as string | null, lastFailure: c.lastFailure as string | null,
      failureReason: latest === "fail" ? resultMessage(c.latestDetail) : null,
      severity: c.severity as CheckDto["severity"], hasOpenIncident: Boolean(c.hasOpenIncident), snoozedUntil: (c.snoozedUntil as string | null) ?? undefined,
      configuredType: type, config, pausedAt: c.pausedAt as string | null, latestDetail: c.latestDetail, latestResult: latest, disabledByCategory: Boolean(c.disabledByCategory),
    };
  });
}

export function summarizeChecks(checks: Array<Pick<CheckDto, "status" | "enabled">>): ChecksSummary {
  const active = checks.filter((c) => c.enabled);
  return {
    total: checks.length, active: active.length, disabled: checks.length - active.length,
    passing: active.filter((c) => c.status === "passing").length, failing: active.filter((c) => c.status === "failing").length,
  };
}

export function toCheckDto(row: CheckRow): CheckDto {
  const { configuredType: _t, config: _c, pausedAt: _p, latestDetail: _d, latestResult: _l, disabledByCategory: _x, ...dto } = row;
  return dto;
}

export type CheckFilters = { status?: string | null; enabled?: string | null; type?: string | null; category?: string | null; q?: string | null; frequency?: string | null };

export function filterChecks<T extends CheckDto>(checks: T[], f: CheckFilters): T[] {
  const q = f.q?.trim().toLowerCase();
  return checks.filter((c) =>
    (!f.status || c.status === f.status) &&
    (f.enabled !== "true" && f.enabled !== "false" ? true : c.enabled === (f.enabled === "true")) &&
    (!f.type || c.checkType === f.type) &&
    (!f.category || c.category === f.category) &&
    (!f.frequency || c.frequencySec === Number(f.frequency)) &&
    (!q || c.name.toLowerCase().includes(q) || c.target.toLowerCase().includes(q) || c.checkType.toLowerCase().includes(q)));
}
