import { db } from "@/lib/db";
import { categorize } from "@/lib/components";
import { dockerStatus, normalizeMonitoring, pm2Status, serviceStatus } from "@/lib/component-status";
import { loadChecks } from "@/lib/server-checks";
import type { ServerConfigurationDto } from "@/lib/api-types";

/** The Configuration tab's data: server details, frequency, category master switches and every component with its monitored flag. */
export async function fetchConfiguration(serverId: string): Promise<ServerConfigurationDto | null> {
  const s = await db.query(
    `SELECT id, display_name AS name, hostname AS "hostLabel", environment, aws_instance_id AS "awsInstanceId", aws_region AS "awsRegion", os_family AS "osFamily", check_interval_sec AS "checkIntervalSec", monitoring_config AS monitoring
     FROM servers WHERE id = $1 AND revoked_at IS NULL`, [serverId]);
  if (s.rowCount !== 1) return null;
  const row = s.rows[0];
  const [containers, units, pm2, checks] = await Promise.all([
    db.query(`SELECT name, image, status, health, restart_count AS "restartCount" FROM server_docker_containers WHERE server_id = $1 ORDER BY name`, [serverId]),
    db.query(`SELECT unit_type AS "unitType", name, active_state AS "activeState", crash_looping AS "crashLooping", last_result AS "lastResult", enabled_state AS "enabledState" FROM server_systemd_units WHERE server_id = $1 ORDER BY name`, [serverId]),
    db.query(`SELECT owner, name, status, crash_looping AS "crashLooping" FROM server_pm2_processes WHERE server_id = $1 ORDER BY owner, name`, [serverId]),
    loadChecks({ serverId }),
  ]);
  const byTarget = new Map(checks.map((c) => [`${c.checkType}:${c.target}`, c]));
  const components: ServerConfigurationDto["components"] = [
    ...(containers.rows as Array<Record<string, unknown>>).map((r) => { const c = byTarget.get(`docker_container:${r.name}`); return { kind: "container" as const, category: categorize("container", r.name as string, r.image as string | null), name: r.name as string, owner: null, status: dockerStatus(r.status as string | null, r.health as string | null, r.restartCount as number | null), monitored: Boolean(c?.enabled), checkId: c?.id ?? null }; }),
    ...(units.rows as Array<Record<string, unknown>>).map((r) => { const timer = r.unitType === "timer"; const c = byTarget.get(`${timer ? "systemd_timer" : "systemd_service"}:${r.name}`); return { kind: (timer ? "timer" : "service") as "timer" | "service", category: categorize(timer ? "timer" : "service", r.name as string), name: r.name as string, owner: null, status: serviceStatus(r.unitType as string, r.activeState as string | null, Boolean(r.crashLooping), r.lastResult as string | null, r.enabledState as string | null), monitored: Boolean(c?.enabled), checkId: c?.id ?? null }; }),
    ...(pm2.rows as Array<Record<string, unknown>>).map((r) => { const c = byTarget.get(`pm2_process:${r.owner}/${r.name}`); return { kind: "pm2" as const, category: categorize("pm2", r.name as string), name: r.name as string, owner: r.owner as string, status: pm2Status(r.status as string, Boolean(r.crashLooping)), monitored: Boolean(c?.enabled), checkId: c?.id ?? null }; }),
  ];
  return {
    server: { id: row.id, name: row.name, hostLabel: row.hostLabel, environment: row.environment, awsInstanceId: row.awsInstanceId, awsRegion: row.awsRegion, osFamily: row.osFamily ?? null },
    checkIntervalSec: Number(row.checkIntervalSec), monitoring: normalizeMonitoring(row.monitoring), components,
  };
}
