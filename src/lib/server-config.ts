import type { PoolClient } from "pg";
import { CONTAINER_NAME_RE, PM2_NAME_RE, PM2_OWNER_RE, UNIT_NAME_RE } from "@/lib/check-validation";
import { isOsFamily } from "@/lib/os-family";
import { categorize, type ComponentCategory } from "@/lib/components";
import { CATEGORY_TO_KEY, categoryEnabled, checkCategory, normalizeMonitoring, type MonitoringConfig, type MonitoringKey } from "@/lib/component-status";

export const FREQUENCY_VALUES = [10, 30, 60, 300] as const;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const AGENT_CHECK_TYPES = ["systemd_service", "systemd_timer", "docker_container", "pm2_process", "windows_service", "launchd_job"] as const;

export class ConfigError extends Error { constructor(message: string, public status = 400) { super(message); } }

export type DetailsUpdate = Partial<{ displayName: string; hostname: string; environment: string; awsInstanceId: string | null; awsRegion: string | null; checkIntervalSec: number; osFamily: string | null }>;

/** Edits server details + frequency on a transaction client. Throws ConfigError on invalid input. Returns the changed field names. */
export async function applyServerDetails(client: PoolClient, id: string, body: DetailsUpdate): Promise<string[]> {
  const sets: string[] = []; const values: unknown[] = [id]; const changed: string[] = [];
  const add = (column: string, value: unknown, field: string) => { values.push(value); sets.push(`${column} = $${values.length}`); changed.push(field); };
  if (body.displayName !== undefined) {
    const v = typeof body.displayName === "string" ? body.displayName.trim() : "";
    if (!v || v.length > 120) throw new ConfigError("Display name is required (max 120 characters).");
    add("display_name", v, "displayName");
  }
  if (body.hostname !== undefined) {
    const v = typeof body.hostname === "string" ? body.hostname.trim() : "";
    if (!v || v.length > 255) throw new ConfigError("Hostname is required (max 255 characters).");
    add("hostname", v, "hostname");
  }
  if (body.environment !== undefined) {
    if (body.environment !== "aws" && body.environment !== "on_prem") throw new ConfigError("Hosting must be aws or on_prem.");
    add("environment", body.environment, "environment");
  }
  if (body.awsInstanceId !== undefined) {
    const v = typeof body.awsInstanceId === "string" ? body.awsInstanceId.trim() : "";
    if (v && !/^[A-Za-z0-9_.:/-]{1,60}$/.test(v)) throw new ConfigError("Invalid AWS instance id.");
    add("aws_instance_id", v || null, "awsInstanceId");
  }
  if (body.awsRegion !== undefined) {
    const v = typeof body.awsRegion === "string" ? body.awsRegion.trim() : "";
    if (v && !/^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(v)) throw new ConfigError("Invalid AWS region.");
    add("aws_region", v || null, "awsRegion");
  }
  if (body.osFamily !== undefined) {
    if (body.osFamily !== null && !isOsFamily(body.osFamily)) throw new ConfigError("osFamily must be linux, windows, macos or docker.");
    add("os_family", body.osFamily, "osFamily");
  }
  let frequency: number | null = null;
  if (body.checkIntervalSec !== undefined) {
    frequency = Number(body.checkIntervalSec);
    if (!(FREQUENCY_VALUES as readonly number[]).includes(frequency)) throw new ConfigError("Frequency must be 10, 30, 60 or 300 seconds.");
    add("check_interval_sec", frequency, "checkIntervalSec");
  }
  if (sets.length === 0) return [];
  const result = await client.query(`UPDATE servers SET ${sets.join(", ")} WHERE id = $1 AND revoked_at IS NULL RETURNING id`, values);
  if (result.rowCount !== 1) throw new ConfigError("Server not found.", 404);
  if (frequency !== null) {
    // One frequency per server: every agent-evaluated check follows it, and the agent adopts it on its next heartbeat.
    await client.query(`UPDATE checks SET interval_sec = $2 WHERE server_id = $1 AND archived_at IS NULL AND check_type = ANY($3::text[])`, [id, frequency, AGENT_CHECK_TYPES]);
  }
  return changed;
}

export type ComponentKind = "service" | "timer" | "container" | "pm2";
const SPEC: Record<ComponentKind, { checkType: string; configFor: (name: string, owner?: string) => Record<string, string> | null; checkName: (name: string, owner?: string) => string }> = {
  service: { checkType: "systemd_service", configFor: (n) => (UNIT_NAME_RE.test(n) ? { unit: n } : null), checkName: (n) => n },
  timer: { checkType: "systemd_timer", configFor: (n) => (UNIT_NAME_RE.test(n) ? { unit: n } : null), checkName: (n) => n },
  container: { checkType: "docker_container", configFor: (n) => (CONTAINER_NAME_RE.test(n) ? { container: n } : null), checkName: (n) => n },
  pm2: { checkType: "pm2_process", configFor: (n, o) => (o && PM2_OWNER_RE.test(o) && PM2_NAME_RE.test(n) ? { owner: o, name: n } : null), checkName: (n, o) => `pm2:${o}/${n}` },
};
export const isComponentKind = (k: unknown): k is ComponentKind => typeof k === "string" && k in SPEC;

export async function loadMonitoring(client: Pick<PoolClient, "query">, serverId: string): Promise<MonitoringConfig | null> {
  const r = await client.query("SELECT monitoring_config FROM servers WHERE id = $1 AND revoked_at IS NULL", [serverId]);
  return r.rowCount === 1 ? normalizeMonitoring(r.rows[0].monitoring_config) : null;
}

/** Turn monitoring of one component (service, timer, container, PM2 process) ON or OFF. OFF disables the check (history kept,
 * any open incident is auto-resolved by the worker, and the agent will not re-create it); ON re-enables the existing check or creates one.
 * ON is refused (409) while the component's whole category is switched off — switch the category on first. */
export async function setComponentMonitoring(client: Pick<PoolClient, "query">, serverId: string, input: { kind: unknown; name: unknown; owner?: unknown; monitor: boolean }) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const owner = typeof input.owner === "string" ? input.owner.trim() : undefined;
  if (!isComponentKind(input.kind)) throw new ConfigError("kind must be service, timer, container or pm2.");
  const kind = input.kind;
  const spec = SPEC[kind];
  const config = spec.configFor(name, owner);
  if (!config) throw new ConfigError("Invalid component name.");
  const server = await client.query("SELECT check_interval_sec, monitoring_config FROM servers WHERE id = $1 AND revoked_at IS NULL", [serverId]);
  if (server.rowCount !== 1) throw new ConfigError("Server not found.", 404);

  const existing = await client.query(
    `SELECT id FROM checks WHERE server_id = $1 AND check_type = $2 AND config @> $3::jsonb ORDER BY (archived_at IS NULL) DESC, created_at DESC LIMIT 1`,
    [serverId, spec.checkType, JSON.stringify(config)],
  );
  let checkId: string | null = existing.rows[0]?.id ?? null;
  if (input.monitor) {
    let image: string | null = null;
    if (kind === "container") image = (await client.query("SELECT image FROM server_docker_containers WHERE server_id = $1 AND name = $2", [serverId, name])).rows[0]?.image ?? null;
    const category: ComponentCategory = categorize(kind, name, image);
    if (!categoryEnabled(normalizeMonitoring(server.rows[0].monitoring_config), category)) throw new ConfigError(`Monitoring of ${CATEGORY_TO_KEY[category]} is switched off for this server; switch it on first.`, 409);
    if (checkId) await client.query("UPDATE checks SET enabled = true, paused_at = NULL, archived_at = NULL, disabled_by_category = false WHERE id = $1", [checkId]);
    else {
      const created = await client.query(
        `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity)
         VALUES ($1, $2, $3, $4, $5, 2, 2, 'critical') RETURNING id`,
        [spec.checkType, spec.checkName(name, owner), serverId, JSON.stringify(config), server.rows[0].check_interval_sec],
      );
      checkId = created.rows[0].id;
    }
  } else if (checkId) {
    await client.query("UPDATE checks SET enabled = false, disabled_by_category = false WHERE id = $1", [checkId]);
  }
  return { monitored: input.monitor, checkId, auditDetail: { kind, [Object.keys(config)[0]]: name, ...(owner ? { owner } : {}) } };
}

/** Every component the agent has reported for this server that belongs to `category`. */
async function discoveredInCategory(client: Pick<PoolClient, "query">, serverId: string, category: ComponentCategory): Promise<Array<{ kind: ComponentKind; name: string; owner?: string }>> {
  const [units, containers, pm2] = await Promise.all([
    client.query("SELECT unit_type, name FROM server_systemd_units WHERE server_id = $1", [serverId]),
    client.query("SELECT name, image FROM server_docker_containers WHERE server_id = $1", [serverId]),
    client.query("SELECT owner, name FROM server_pm2_processes WHERE server_id = $1", [serverId]),
  ]);
  const out: Array<{ kind: ComponentKind; name: string; owner?: string }> = [];
  for (const u of units.rows as Array<{ unit_type: string; name: string }>) { const kind: ComponentKind = u.unit_type === "timer" ? "timer" : "service"; if (categorize(kind, u.name) === category) out.push({ kind, name: u.name }); }
  for (const c of containers.rows as Array<{ name: string; image: string | null }>) if (categorize("container", c.name, c.image) === category) out.push({ kind: "container", name: c.name });
  for (const p of pm2.rows as Array<{ owner: string; name: string }>) if (categorize("pm2", p.name) === category) out.push({ kind: "pm2", name: p.name, owner: p.owner });
  return out;
}

/** Category master switch. OFF: every active check of the category is disabled and flagged `disabled_by_category`.
 * ON: exactly the checks that the switch disabled are re-enabled (checks the operator had turned off individually stay off). */
export async function setCategoryMonitoring(client: PoolClient, serverId: string, key: MonitoringKey, on: boolean): Promise<{ changedChecks: number; addedChecks: number }> {
  const category = (Object.keys(CATEGORY_TO_KEY) as ComponentCategory[]).find((c) => CATEGORY_TO_KEY[c] === key)!;
  await client.query(`UPDATE servers SET monitoring_config = monitoring_config || jsonb_build_object($2::text, $3::boolean) WHERE id = $1 AND revoked_at IS NULL`, [serverId, key, on]);
  const rows = await client.query(
    `SELECT c.id, c.check_type, c.name, c.config, c.enabled, c.disabled_by_category,
            (SELECT d.image FROM server_docker_containers d WHERE d.server_id = c.server_id AND c.check_type = 'docker_container' AND d.name = c.config->>'container' LIMIT 1) AS image
     FROM checks c WHERE c.server_id = $1 AND c.archived_at IS NULL AND c.check_type = ANY($2::text[])`, [serverId, AGENT_CHECK_TYPES]);
  const inCategory = (rows.rows as Array<{ id: string; check_type: string; name: string; config: Record<string, unknown>; enabled: boolean; disabled_by_category: boolean; image: string | null }>)
    .filter((c) => checkCategory(c.check_type, c.name, c.config, c.image) === category);
  // ON means "monitor everything of this kind on the server": every existing check of the category is switched on
  // (including ones that were turned off one by one) and a check is ADDED for every discovered service / container /
  // PM2 process / database that has none yet. OFF disables every active check of the category.
  const ids = on ? inCategory.filter((c) => !c.enabled).map((c) => c.id) : inCategory.filter((c) => c.enabled).map((c) => c.id);
  if (ids.length > 0) {
    await client.query(on ? "UPDATE checks SET enabled = true, paused_at = NULL, archived_at = NULL, disabled_by_category = false WHERE id = ANY($1::uuid[])" : "UPDATE checks SET enabled = false, disabled_by_category = true WHERE id = ANY($1::uuid[])", [ids]);
  }
  let added = 0;
  if (on) {
    for (const item of await discoveredInCategory(client, serverId, category)) {
      const have = inCategory.some((c) => {
        const cfg = c.config;
        return item.kind === "pm2" ? c.check_type === "pm2_process" && cfg.owner === item.owner && cfg.name === item.name
          : item.kind === "container" ? c.check_type === "docker_container" && cfg.container === item.name
          : c.check_type === (item.kind === "timer" ? "systemd_timer" : "systemd_service") && cfg.unit === item.name;
      });
      if (have) continue;
      await setComponentMonitoring(client, serverId, { kind: item.kind, name: item.name, owner: item.owner, monitor: true });
      added += 1;
    }
  }
  return { changedChecks: ids.length + added, addedChecks: added };
}
