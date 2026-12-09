import { db } from "@/lib/db";
import { agentState, categorize } from "@/lib/components";
import { describeSchedule, isWithinWorkingHours } from "../../apps/worker/src/notification-schedule";
import { countComponents, dockerStatus, healthReason, pm2Status, serviceStatus } from "@/lib/component-status";
import { loadChecks, summarizeChecks } from "@/lib/server-checks";
import type { ServerDto } from "@/lib/api-types";
import type { ComponentStatus, HealthStatus } from "@/lib/status";
import type { OsFamily } from "@/lib/os-family";

/** Health, from first principles: a server is healthy only when its agent is connected AND every ACTIVE
 * (enabled, not paused) non-heartbeat check passes. Disabled checks — including everything a switched-off monitoring
 * category disabled — never count. Pending agents (never reported) are "unknown". */
export function computeHealth(agentStatus: string, failingCount: number): HealthStatus {
  if (agentStatus === "pending") return "unknown";
  return agentStatus === "connected" && failingCount === 0 ? "healthy" : "unhealthy";
}

/** One round trip per concern (servers, checks+latest result, open incidents, inventory) and the grouping done in JS:
 * constant-size per server regardless of how many results exist. Returns the exact `ServerDto` of docs/API_CONTRACT.md. */
export async function fetchServerSummaries(serverId?: string): Promise<ServerDto[]> {
  const params: unknown[] = serverId ? [serverId] : [];
  const where = serverId ? "AND s.id = $1" : "";
  const servers = await db.query(`
    SELECT s.id, s.display_name AS name, s.hostname AS host, s.environment, s.tags, s.status, s.last_heartbeat AS "lastSeen",
      EXTRACT(EPOCH FROM (now() - s.last_heartbeat))::int AS "heartbeatAgeSec",
      s.cpu_percent::float8 AS "cpuPercent", s.mem_percent::float8 AS "memPercent", s.disk_percent::float8 AS "diskPercent",
      s.agent_version AS "agentVersion", s.agent_hostname AS "agentHostname", s.last_ip AS "lastIp", s.os,
      s.agent_uptime_sec AS "agentUptimeSec", s.agent_cpu_percent::float8 AS "agentCpuPercent", s.agent_mem_mb AS "agentMemMb",
      s.agent_last_error AS "agentLastError", s.agent_last_error_at AS "agentLastErrorAt",
      s.check_interval_sec AS "checkIntervalSec", s.aws_instance_id AS "awsInstanceId", s.aws_region AS "awsRegion", s.os_family AS "osFamily", s.created_at AS "createdAt"
    FROM servers s WHERE s.revoked_at IS NULL ${where} ORDER BY s.display_name`, params);
  if (servers.rowCount === 0) return [];

  const [checks, heartbeatLatest, openIncidents, containers, units, pm2, scheduleRows] = await Promise.all([
    loadChecks({ serverId }),
    db.query(`SELECT c.server_id AS "serverId", max(r.received_at) AS "at" FROM checks c JOIN LATERAL (SELECT received_at FROM check_results x WHERE x.check_id = c.id ORDER BY received_at DESC LIMIT 1) r ON true
              WHERE c.check_type = 'agent_heartbeat' AND c.archived_at IS NULL ${serverId ? "AND c.server_id = $1" : ""} GROUP BY c.server_id`, params),
    db.query(`SELECT i.check_id AS "checkId", i.opened_at AS "openedAt", (i.status = 'acknowledged') AS "acknowledged" FROM incidents i JOIN checks c ON c.id = i.check_id WHERE i.status IN ('open', 'acknowledged') ${serverId ? "AND c.server_id = $1" : ""}`, params),
    db.query(`SELECT server_id AS "serverId", name, image, status, health, restart_count AS "restartCount" FROM server_docker_containers ${serverId ? "WHERE server_id = $1" : ""}`, params),
    db.query(`SELECT server_id AS "serverId", unit_type AS "unitType", name, active_state AS "activeState", crash_looping AS "crashLooping", last_result AS "lastResult", enabled_state AS "enabledState" FROM server_systemd_units ${serverId ? "WHERE server_id = $1" : ""}`, params),
    db.query(`SELECT server_id AS "serverId", owner, name, status, crash_looping AS "crashLooping" FROM server_pm2_processes ${serverId ? "WHERE server_id = $1" : ""}`, params),
    db.query(`SELECT server_id AS "serverId", enabled, timezone, days, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end" FROM server_notification_schedules ${serverId ? "WHERE server_id = $1" : ""}`, params),
  ]);
  const scheduleBy = new Map((scheduleRows.rows as Array<{ serverId: string; enabled: boolean; timezone: string; days: number[]; start: string; end: string }>)
    .map((r) => [r.serverId, { enabled: r.enabled, timezone: r.timezone, days: r.days.map(Number), start: r.start, end: r.end }]));

  const group = <T extends { serverId: string | null }>(rows: T[]) => { const m = new Map<string, T[]>(); for (const r of rows) { if (!r.serverId) continue; if (!m.has(r.serverId)) m.set(r.serverId, []); m.get(r.serverId)!.push(r); } return m; };
  const checksBy = group(checks);
  const containersBy = group(containers.rows as Array<{ serverId: string; name: string; image: string | null; status: string | null; health: string | null; restartCount: number | null }>);
  const unitsBy = group(units.rows as Array<{ serverId: string; unitType: string; name: string; activeState: string | null; crashLooping: boolean; lastResult: string | null; enabledState: string | null }>);
  const pm2By = group(pm2.rows as Array<{ serverId: string; owner: string; name: string; status: string; crashLooping: boolean }>);
  const heartbeatAt = new Map((heartbeatLatest.rows as Array<{ serverId: string; at: string }>).map((r) => [r.serverId, r.at]));
  const incidentSince = new Map((openIncidents.rows as Array<{ checkId: string; openedAt: string; acknowledged: boolean }>).map((r) => [r.checkId, r.openedAt]));
  const acknowledged = new Set((openIncidents.rows as Array<{ checkId: string; acknowledged: boolean }>).filter((r) => r.acknowledged).map((r) => r.checkId));
  const nowMs = Date.now();

  return (servers.rows as Array<Record<string, unknown>>).map((s) => {
    const id = s.id as string;
    const state = agentState(s.status as string, s.heartbeatAgeSec as number | null);
    const own = checksBy.get(id) ?? [];
    const active = own.filter((c) => c.enabled);
    const failingChecks = active.filter((c) => c.status === "failing").sort((a, b) => (a.severity === b.severity ? a.name.localeCompare(b.name) : a.severity === "critical" ? -1 : b.severity === "critical" ? 1 : 0));

    const csAll = containersBy.get(id) ?? [];
    const usAll = unitsBy.get(id) ?? [];
    const psAll = pm2By.get(id) ?? [];
    const containerStatus = new Map<string, { status: ComponentStatus; raw: string | null }>(csAll.map((c) => [c.name, { status: dockerStatus(c.status, c.health, c.restartCount), raw: `${c.status ?? ""} ${c.health ?? ""}` }]));
    const unitState = new Map<string, { status: ComponentStatus; raw: string | null }>(usAll.map((u) => [`${u.unitType}:${u.name}`, { status: serviceStatus(u.unitType, u.activeState, u.crashLooping, u.lastResult, u.enabledState), raw: u.activeState }]));
    const pm2State = new Map<string, { status: ComponentStatus; raw: string | null }>(psAll.map((p) => [`${p.owner}/${p.name}`, { status: pm2Status(p.status, p.crashLooping), raw: p.status }]));
    const stateOf = (c: (typeof own)[number]) => c.checkType === "docker_container" ? containerStatus.get(c.target) ?? null
      : c.checkType === "systemd_service" ? unitState.get(`service:${c.target}`) ?? null
      : c.checkType === "systemd_timer" ? unitState.get(`timer:${c.target}`) ?? null
      : c.checkType === "pm2_process" ? pm2State.get(c.target) ?? null : null;

    const healthReasons: string[] = [];
    const hb = s.heartbeatAgeSec as number | null;
    if (state === "offline") healthReasons.push(hb !== null ? `Agent is offline (no heartbeat for ${Math.round(hb / 60)} min)` : "Agent is offline");
    else if (state === "stale") healthReasons.push("Agent heartbeat is stale");
    for (const c of failingChecks.slice(0, 8)) healthReasons.push(healthReason(c.checkType, c.target, stateOf(c)));
    if (failingChecks.length > 8) healthReasons.push(`+${failingChecks.length - 8} more failing checks`);

    const healthStatus = computeHealth(state, failingChecks.length);
    const lastHealthCheckAt = [...own.map((c) => c.lastChecked), heartbeatAt.get(id) ?? null].reduce<string | null>((m, t) => (t && (!m || t > m) ? t : m), null);

    // Counts cover only what is MONITORED (an enabled check exists). A service/container you switched off — or one that was never
    // monitored — stays in the server's inventory page but is not counted or shown as failed on cards, the dashboard or the TV.
    const monitored = new Set(active.map((c) => `${c.checkType}:${c.target}`));
    const cs = csAll.filter((c) => monitored.has(`docker_container:${c.name}`));
    const us = usAll.filter((u) => monitored.has(`${u.unitType === "timer" ? "systemd_timer" : "systemd_service"}:${u.name}`));
    const ps = psAll.filter((p) => monitored.has(`pm2_process:${p.owner}/${p.name}`));
    const containerStatuses = cs.map((c) => containerStatus.get(c.name)!.status);
    const serviceStatuses = us.map((u) => unitState.get(`${u.unitType}:${u.name}`)!.status);
    // "databases" counts the database-category containers and units; they are ALSO included in docker / services.
    const dbStatuses = [
      ...cs.filter((c) => categorize("container", c.name, c.image) === "database").map((c) => containerStatus.get(c.name)!.status),
      ...us.filter((u) => categorize(u.unitType === "timer" ? "timer" : "service", u.name) === "database").map((u) => unitState.get(`${u.unitType}:${u.name}`)!.status),
    ];

    return {
      id, name: s.name as string, hostLabel: s.host as string, environment: s.environment as ServerDto["environment"], tags: (s.tags as string[]) ?? [],
      agentStatus: state, healthStatus, healthReasons,
      lastHeartbeat: s.lastSeen as string | null, heartbeatAgeSec: hb, lastHealthCheckAt,
      cpuPercent: s.cpuPercent as number | null, memPercent: s.memPercent as number | null, diskPercent: s.diskPercent as number | null,
      docker: countComponents(containerStatuses), services: countComponents(serviceStatuses), processes: countComponents(ps.map((p) => pm2State.get(`${p.owner}/${p.name}`)!.status)), databases: countComponents(dbStatuses),
      crashLooping: us.filter((u) => u.crashLooping).length + ps.filter((p) => p.crashLooping).length,
      checks: summarizeChecks(own),
      failing: failingChecks.map((c) => ({ checkId: c.id, name: c.target, checkType: c.checkType, category: c.category, since: incidentSince.get(c.id) ?? c.lastChecked, acknowledged: acknowledged.has(c.id), snoozed: Boolean(c.snoozedUntil && Date.parse(c.snoozedUntil) > nowMs) })),
      agent: {
        version: s.agentVersion as string | null, hostname: (s.agentHostname as string | null) ?? null, ip: s.lastIp as string | null, os: s.os as string | null,
        uptimeSec: s.agentUptimeSec as number | null, cpuPercent: s.agentCpuPercent as number | null, memMb: s.agentMemMb as number | null,
        lastError: s.agentLastError as string | null, lastErrorAt: s.agentLastErrorAt as string | null,
      },
      notificationSchedule: (() => {
        const sch = scheduleBy.get(id);
        return sch ? { ...sch, paused: sch.enabled && !isWithinWorkingHours(sch, new Date(nowMs)), description: describeSchedule(sch) } : null;
      })(),
      checkIntervalSec: Number(s.checkIntervalSec), awsInstanceId: s.awsInstanceId as string | null, awsRegion: s.awsRegion as string | null, osFamily: (s.osFamily as OsFamily | null) ?? null, createdAt: s.createdAt as string,
    } satisfies ServerDto;
  });
}
