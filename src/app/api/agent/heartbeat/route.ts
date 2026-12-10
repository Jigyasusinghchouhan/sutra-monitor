import { isDefaultOsUnit, isMonitorOwnContainer } from "@/lib/default-units";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashSecret } from "@/lib/agent-crypto";
import { categorize } from "@/lib/components";
import { categoryEnabled, normalizeMonitoring } from "@/lib/component-status";
import { recordStatusEvent } from "@/lib/status-events";
import { parseHostInventory } from "@/lib/host-inventory";
import { syncHostInventory } from "@/lib/host-inventory-store";
import { parseAgentMetrics } from "@/lib/custom-metrics";
import { storePoints } from "@/lib/custom-metrics-store";
import { CONTAINER_NAME_RE, PM2_NAME_RE, PM2_OWNER_RE, UNIT_NAME_RE } from "@/lib/check-validation";

export const runtime = "nodejs";

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const RESTART_LOOP_THRESHOLD = 3;
const MAX_BODY_BYTES = 5_000_000;
const MAX_ITEMS = 3000;

type Tx = import("pg").PoolClient;

/** Auto-provisions a check the moment a systemd unit/container is either currently healthy (so
 * future regressions get caught) or observably broken right now (failed/crash-looping) — but
 * never for a unit that's just quietly, legitimately inactive. Set-based (one statement per kind,
 * not one per unit), and tombstoned: if a check for that target EVER existed on this server — including
 * one an admin archived on purpose — it is never silently re-created. */
const MAX_AUTO_CHECKS_PER_SERVER = Number(process.env.MONITOR_MAX_AUTO_CHECKS_PER_SERVER ?? 500);

async function ensureChecks(tx: Tx, serverId: string, checkType: "systemd_service" | "systemd_timer" | "docker_container", targets: string[], intervalSec = 20) {
  // Names come from the agent: only well-formed ones may become checks, and a compromised agent cannot flood
  // the system with auto-created critical checks (per-server quota).
  const valid = targets.filter((t) => (checkType === "docker_container" ? CONTAINER_NAME_RE : UNIT_NAME_RE).test(t));
  if (valid.length === 0) return;
  targets = valid;
  const key = checkType === "docker_container" ? "container" : "unit";
  await tx.query(
    `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity)
     SELECT $2::text, t.name, $1::uuid, jsonb_build_object($3::text, t.name), $6::int, 2, 2, 'critical'
     FROM unnest($4::text[]) AS t(name)
     WHERE NOT EXISTS (SELECT 1 FROM checks c WHERE c.server_id = $1::uuid AND c.check_type = $2::text AND c.config->>$3::text = t.name)
     LIMIT GREATEST(0, $5::int - (SELECT count(*)::int FROM checks q WHERE q.server_id = $1::uuid AND q.archived_at IS NULL))`,
    [serverId, checkType, key, targets, MAX_AUTO_CHECKS_PER_SERVER, intervalSec],
  );
}

/** One auto-provisioned check per PM2 process (name pm2:<owner>/<name>, config {owner,name}); tombstoned like the others. */
async function ensurePm2Checks(tx: Tx, serverId: string, processes: Array<{ owner: string; name: string }>, intervalSec = 20) {
  const valid = processes.filter((p) => PM2_OWNER_RE.test(p.owner) && PM2_NAME_RE.test(p.name));
  if (valid.length === 0) return;
  await tx.query(
    `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity)
     SELECT 'pm2_process', 'pm2:' || t.owner || '/' || t.name, $1::uuid, jsonb_build_object('owner', t.owner, 'name', t.name), $5::int, 2, 2, 'critical'
     FROM unnest($2::text[], $3::text[]) AS t(owner, name)
     WHERE NOT EXISTS (SELECT 1 FROM checks c WHERE c.server_id = $1::uuid AND c.check_type = 'pm2_process' AND c.config->>'owner' = t.owner AND c.config->>'name' = t.name)
     LIMIT GREATEST(0, $4::int - (SELECT count(*)::int FROM checks q WHERE q.server_id = $1::uuid AND q.archived_at IS NULL))`,
    [serverId, valid.map((p) => p.owner), valid.map((p) => p.name), MAX_AUTO_CHECKS_PER_SERVER, intervalSec],
  );
}

const str = (value: unknown, max: number): string | null => (typeof value === "string" ? value.slice(0, max) : null);

export async function POST(request: NextRequest) {
  const authorization = request.headers.get("authorization") ?? "";
  const credential = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  const body = await request.json().catch(() => null);
  const sequence = Number.isSafeInteger(body?.sequence) ? Number(body.sequence) : null;
  const agentVersion = typeof body?.agentVersion === "string" ? body.agentVersion.slice(0, 80) : null;
  const resources = body?.resources && typeof body.resources === "object" ? body.resources as Record<string, unknown> : {};
  const cpuPercent = numberOrNull(resources.cpuPercent);
  const memPercent = numberOrNull(resources.memPercent);
  const memUsedMb = numberOrNull(resources.memUsedMb);
  const memTotalMb = numberOrNull(resources.memTotalMb);
  const diskPercent = numberOrNull(resources.diskPercent);
  const diskUsedGb = numberOrNull(resources.diskUsedGb);
  const diskTotalGb = numberOrNull(resources.diskTotalGb);
  const agentHealth = body?.agentHealth && typeof body.agentHealth === "object" ? body.agentHealth as Record<string, unknown> : {};
  const agentCpuPercent = numberOrNull(agentHealth.cpuPercent);
  const agentMemMb = numberOrNull(agentHealth.memRssMb);
  const agentUptimeSec = numberOrNull(agentHealth.uptimeSec);
  const agentLastError = typeof agentHealth.lastError === "string" ? agentHealth.lastError.slice(0, 1000) : null;
  const agentLastErrorAt = typeof agentHealth.lastErrorAt === "string" ? agentHealth.lastErrorAt : null;

  if (!credential || sequence === null || sequence < 1) {
    return NextResponse.json({ error: "A bearer credential and positive sequence are required." }, { status: 400 });
  }
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large." }, { status: 413 });
  }

  const os = typeof body?.os === "string" ? body.os.slice(0, 255) : null;
  const credentialHash = hashSecret(credential);

  const result = await db.query(
    `UPDATE servers s
     SET last_heartbeat = now(), agent_version = COALESCE($2, s.agent_version),
         status = 'active', last_agent_sequence = $3,
         cpu_percent = $4, mem_percent = $5, mem_used_mb = $6, mem_total_mb = $7,
         disk_percent = $8, disk_used_gb = $9, disk_total_gb = $10,
         resources_updated_at = now(),
         agent_cpu_percent = $11, agent_mem_mb = $12, agent_uptime_sec = $13,
         agent_last_error = $14, agent_last_error_at = $15,
         os = COALESCE($16, s.os), last_ip = COALESCE($17, s.last_ip), agent_hostname = COALESCE($18, s.agent_hostname)
     FROM agent_credentials c
     WHERE c.server_id = s.id
       AND c.credential_hash = $1
       AND c.revoked_at IS NULL
       AND (c.expires_at IS NULL OR c.expires_at > now())
       AND s.revoked_at IS NULL
       AND $3 > s.last_agent_sequence
     RETURNING s.id, s.last_heartbeat AS "lastHeartbeat", s.last_agent_sequence AS "sequence", c.expires_at AS "credentialExpiresAt", s.check_interval_sec AS "checkIntervalSec", s.monitoring_config AS "monitoringConfig",
       (SELECT o.status FROM servers o WHERE o.id = s.id) AS "previousStatus"`,
    [credentialHash, agentVersion, sequence, cpuPercent, memPercent, memUsedMb, memTotalMb, diskPercent, diskUsedGb, diskTotalGb, agentCpuPercent, agentMemMb, agentUptimeSec, agentLastError, agentLastErrorAt, os, request.headers.get("x-real-ip")?.slice(0, 64) ?? null, typeof body?.hostname === "string" ? body.hostname.slice(0, 255) : null],
  );

  if (result.rowCount !== 1) {
    // Distinguish "credential is dead" (401: agent must stop and an operator must re-enroll) from
    // "your sequence is behind" (409: agent just needs to jump ahead) — conflating them made a clock
    // step-back look like a revoked credential.
    const known = await db.query(
      `SELECT s.last_agent_sequence AS "lastSequence" FROM servers s JOIN agent_credentials c ON c.server_id = s.id
       WHERE c.credential_hash = $1 AND c.revoked_at IS NULL AND (c.expires_at IS NULL OR c.expires_at > now()) AND s.revoked_at IS NULL`,
      [credentialHash],
    );
    if (known.rowCount === 1) return NextResponse.json({ error: "Sequence is out of order.", lastSequence: Number(known.rows[0].lastSequence) }, { status: 409 });
    return NextResponse.json({ error: "Credential is invalid, revoked, or expired." }, { status: 401 });
  }

  const serverId = result.rows[0].id as string;
  const intervalSec = Number(result.rows[0].checkIntervalSec) || 20;
  // A category the operator switched OFF must not get new checks auto-provisioned (inventory is still stored).
  const monitoring = normalizeMonitoring(result.rows[0].monitoringConfig);
  if (result.rows[0].previousStatus === "stale" || result.rows[0].previousStatus === "pending") {
    await recordStatusEvent({ type: "agent.connected", serverId, subject: null, detail: result.rows[0].previousStatus === "pending" ? "First heartbeat received" : "Heartbeat resumed" });
  }
  if (cpuPercent !== null || memPercent !== null || diskPercent !== null) {
    await db.query(`INSERT INTO server_resource_metrics (server_id, cpu_percent, mem_percent, disk_percent) VALUES ($1, $2, $3, $4)`, [serverId, cpuPercent, memPercent, diskPercent]);
  }

  // Inventory sync is skipped for any collector the agent says failed — otherwise "docker is down" would
  // look like "every container was deleted" and wipe the inventory (and hide the outage).
  const collectors = body?.collectors && typeof body.collectors === "object" ? body.collectors as { systemd?: unknown; docker?: unknown } : {};
  const dockerOk = collectors.docker !== false;
  const inventoryOk = dockerOk && (collectors as { dockerInventory?: unknown }).dockerInventory !== false;
  // Only an explicit false means "the agent tried and cannot read systemd". null/absent = not applicable (Windows/macOS agents send
  // systemd:null) or an older agent: never an alert. Windows/macOS inventories are stored separately (server_host_services).
  const systemdOk = collectors.systemd !== false;

  const tx = await db.connect();
  try {
    await tx.query("BEGIN");
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`inventory:${serverId}`]); // serialises auto-provisioning per server

    if (dockerOk) {
      const containers = (Array.isArray(body?.docker) ? body.docker : []).slice(0, MAX_ITEMS).filter((c: unknown): c is Record<string, unknown> => typeof c === "object" && c !== null && typeof (c as { name?: unknown }).name === "string" && (c as { name: string }).name.length > 0)
        // The monitor's own containers (web, worker, agent) are not part of what the dashboard shows or alerts on.
        .filter((c: Record<string, unknown>) => !isMonitorOwnContainer(c.name as string, typeof c.image === "string" ? c.image : null));
      const names = containers.map((c: Record<string, unknown>) => (c.name as string).slice(0, 255));
      await tx.query(
        `INSERT INTO server_docker_containers (server_id, name, image, status, ports, container_id, health, cpu_percent, mem_percent, restart_count, updated_at)
         SELECT $1::uuid, * , now() FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::float8[], $9::float8[], $10::int[])
         ON CONFLICT (server_id, name) DO UPDATE SET image = EXCLUDED.image, status = EXCLUDED.status, ports = EXCLUDED.ports, container_id = EXCLUDED.container_id,
           health = EXCLUDED.health, cpu_percent = EXCLUDED.cpu_percent, mem_percent = EXCLUDED.mem_percent, restart_count = EXCLUDED.restart_count, updated_at = now()`,
        [serverId, names,
          containers.map((c: Record<string, unknown>) => str(c.image, 255)), containers.map((c: Record<string, unknown>) => str(c.status, 255)), containers.map((c: Record<string, unknown>) => str(c.ports, 500)),
          containers.map((c: Record<string, unknown>) => str(c.id, 64)), containers.map((c: Record<string, unknown>) => str(c.health, 50)),
          containers.map((c: Record<string, unknown>) => numberOrNull(c.cpuPercent)), containers.map((c: Record<string, unknown>) => numberOrNull(c.memPercent)),
          containers.map((c: Record<string, unknown>) => { const n = numberOrNull(c.restartCount); return n === null ? null : Math.trunc(n); })],
      );
      await tx.query(`DELETE FROM server_docker_containers WHERE server_id = $1 AND NOT (name = ANY($2::text[]))`, [serverId, names]);
      await ensureChecks(tx, serverId, "docker_container", containers
        .filter((c: Record<string, unknown>) => categoryEnabled(monitoring, categorize("container", c.name as string, typeof c.image === "string" ? c.image : null)))
        .filter((c: Record<string, unknown>) => { const rc = numberOrNull(c.restartCount); return (typeof c.status === "string" && c.status.startsWith("Up")) || (rc != null && rc >= RESTART_LOOP_THRESHOLD); })
        .map((c: Record<string, unknown>) => (c.name as string).slice(0, 255)));

      if (inventoryOk) {
      const images = (Array.isArray(body?.dockerImages) ? body.dockerImages : []).slice(0, MAX_ITEMS).filter((i: Record<string, unknown>) => typeof i?.repository === "string" && (i.repository as string).length > 0);
      await tx.query(
        `INSERT INTO server_docker_images (server_id, repository, tag, size, created_since, updated_at)
         SELECT DISTINCT ON (repository, tag) $1::uuid, repository, tag, size, created_since, now() FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS t(repository, tag, size, created_since)
         ON CONFLICT (server_id, repository, tag) DO UPDATE SET size = EXCLUDED.size, created_since = EXCLUDED.created_since, updated_at = now()`,
        [serverId, images.map((i: Record<string, unknown>) => (i.repository as string).slice(0, 255)), images.map((i: Record<string, unknown>) => str(i.tag, 100) ?? ""), images.map((i: Record<string, unknown>) => str(i.size, 50)), images.map((i: Record<string, unknown>) => str(i.createdSince, 100))],
      );
      await tx.query(
        `DELETE FROM server_docker_images d WHERE d.server_id = $1 AND NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[]) AS keep(repository, tag) WHERE keep.repository = d.repository AND keep.tag = d.tag)`,
        [serverId, images.map((i: Record<string, unknown>) => (i.repository as string).slice(0, 255)), images.map((i: Record<string, unknown>) => str(i.tag, 100) ?? "")],
      );

      const networks = (Array.isArray(body?.dockerNetworks) ? body.dockerNetworks : []).slice(0, MAX_ITEMS).filter((n: Record<string, unknown>) => typeof n?.name === "string" && (n.name as string).length > 0);
      const networkNames = networks.map((n: Record<string, unknown>) => (n.name as string).slice(0, 255));
      await tx.query(
        `INSERT INTO server_docker_networks (server_id, name, driver, updated_at)
         SELECT DISTINCT ON (name) $1::uuid, name, driver, now() FROM unnest($2::text[], $3::text[]) AS t(name, driver)
         ON CONFLICT (server_id, name) DO UPDATE SET driver = EXCLUDED.driver, updated_at = now()`,
        [serverId, networkNames, networks.map((n: Record<string, unknown>) => str(n.driver, 50))],
      );
      await tx.query(`DELETE FROM server_docker_networks WHERE server_id = $1 AND NOT (name = ANY($2::text[]))`, [serverId, networkNames]);

      const volumes = (Array.isArray(body?.dockerVolumes) ? body.dockerVolumes : []).slice(0, MAX_ITEMS).filter((v: Record<string, unknown>) => typeof v?.name === "string" && (v.name as string).length > 0);
      const volumeNames = volumes.map((v: Record<string, unknown>) => (v.name as string).slice(0, 255));
      await tx.query(
        `INSERT INTO server_docker_volumes (server_id, name, driver, mountpoint, updated_at)
         SELECT DISTINCT ON (name) $1::uuid, name, driver, mountpoint, now() FROM unnest($2::text[], $3::text[], $4::text[]) AS t(name, driver, mountpoint)
         ON CONFLICT (server_id, name) DO UPDATE SET driver = EXCLUDED.driver, mountpoint = EXCLUDED.mountpoint, updated_at = now()`,
        [serverId, volumeNames, volumes.map((v: Record<string, unknown>) => str(v.driver, 50)), volumes.map((v: Record<string, unknown>) => str(v.mountpoint, 500))],
      );
      await tx.query(`DELETE FROM server_docker_volumes WHERE server_id = $1 AND NOT (name = ANY($2::text[]))`, [serverId, volumeNames]);
      }
    }

    if (systemdOk) {
      const systemd = body?.systemd && typeof body.systemd === "object" ? body.systemd as Record<string, unknown> : {};
      // Stock OS units are never stored or auto-monitored (an operator's existing check keeps running agent-side; it just is
      // not listed as inventory). MONITOR_KEEP_UNITS opts a unit back in.
      const keepUnit = (x: Record<string, unknown>) => typeof x?.unit === "string" && (x.unit as string).length > 0 && !isDefaultOsUnit(x.unit as string);
      const services = (Array.isArray(systemd.services) ? systemd.services : []).slice(0, MAX_ITEMS).filter(keepUnit) as Array<Record<string, unknown>>;
      const timers = (Array.isArray(systemd.timers) ? systemd.timers : []).slice(0, MAX_ITEMS).filter(keepUnit) as Array<Record<string, unknown>>;
      const trunc = (n: unknown) => { const v = numberOrNull(n); return v === null ? null : Math.trunc(v); };
      const looping = (restarts: unknown) => { const v = numberOrNull(restarts); return v != null && v >= RESTART_LOOP_THRESHOLD; };

      await tx.query(
        `INSERT INTO server_systemd_units (server_id, unit_type, name, active_state, enabled_state, restart_count, crash_looping, updated_at)
         SELECT DISTINCT ON (name) $1::uuid, 'service', name, active, enabled, restarts, crash, now() FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::bool[]) AS t(name, active, enabled, restarts, crash)
         ON CONFLICT (server_id, unit_type, name) DO UPDATE SET active_state = EXCLUDED.active_state, enabled_state = EXCLUDED.enabled_state, restart_count = EXCLUDED.restart_count, crash_looping = EXCLUDED.crash_looping, updated_at = now()`,
        [serverId, services.map((x) => (x.unit as string).slice(0, 255)), services.map((x) => str(x.active, 50)), services.map((x) => str(x.enabled, 50)), services.map((x) => trunc(x.nRestarts)), services.map((x) => looping(x.nRestarts))],
      );
      await tx.query(
        `INSERT INTO server_systemd_units (server_id, unit_type, name, active_state, last_result, restart_count, crash_looping, updated_at)
         SELECT DISTINCT ON (name) $1::uuid, 'timer', name, active, last_result, restarts, crash, now() FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::bool[]) AS t(name, active, last_result, restarts, crash)
         ON CONFLICT (server_id, unit_type, name) DO UPDATE SET active_state = EXCLUDED.active_state, last_result = EXCLUDED.last_result, restart_count = EXCLUDED.restart_count, crash_looping = EXCLUDED.crash_looping, updated_at = now()`,
        [serverId, timers.map((x) => (x.unit as string).slice(0, 255)), timers.map((x) => str(x.active, 50)), timers.map((x) => str(x.lastResult, 50)), timers.map((x) => trunc(x.nRestarts)),
          timers.map((x) => looping(x.nRestarts) || Boolean(typeof x.lastResult === "string" && x.lastResult && x.lastResult !== "success"))],
      );
      await tx.query(
        `DELETE FROM server_systemd_units u WHERE u.server_id = $1 AND NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[]) AS keep(type, name) WHERE keep.type = u.unit_type AND keep.name = u.name)`,
        [serverId, [...services.map(() => "service"), ...timers.map(() => "timer")], [...services.map((x) => (x.unit as string).slice(0, 255)), ...timers.map((x) => (x.unit as string).slice(0, 255))]],
      );
      const worthy = (x: Record<string, unknown>) => x.active === "active" || x.active === "failed" || looping(x.nRestarts) || (typeof x.lastResult === "string" && x.lastResult !== "" && x.lastResult !== "success");
      await ensureChecks(tx, serverId, "systemd_service", services.filter((x) => categoryEnabled(monitoring, categorize("service", x.unit as string))).filter(worthy).map((x) => (x.unit as string).slice(0, 255)), intervalSec);
      await ensureChecks(tx, serverId, "systemd_timer", timers.filter((x) => categoryEnabled(monitoring, categorize("timer", x.unit as string))).filter(worthy).map((x) => (x.unit as string).slice(0, 255)), intervalSec);
    }
    // PM2: per-owner. An owner whose PM2 could not be queried (ok:false) keeps its stored rows; owners that reported are
    // replaced exactly. Skipped entirely when the agent says the PM2 collector as a whole failed.
    if ((collectors as { pm2?: unknown }).pm2 !== false && Array.isArray(body?.pm2)) {
      const reported = (body.pm2 as Array<Record<string, unknown>>).slice(0, 50).filter((o) => typeof o?.owner === "string" && PM2_OWNER_RE.test(o.owner as string) && o.ok === true && Array.isArray(o.processes));
      for (const o of reported) {
        const owner = o.owner as string;
        const procs = (o.processes as Array<Record<string, unknown>>).slice(0, 500).filter((p) => typeof p?.name === "string" && PM2_NAME_RE.test(p.name as string));
        const int = (v: unknown) => { const n = numberOrNull(v); return n === null ? null : Math.trunc(n); };
        await tx.query(
          `INSERT INTO server_pm2_processes (server_id, owner, name, pm_id, pid, status, restarts, unstable_restarts, started_at, cpu_percent, memory_bytes, exec_mode, crash_looping, updated_at)
           SELECT $1::uuid, $2::text, t.name, t.pm_id, t.pid, t.status, t.restarts, t.unstable, CASE WHEN t.started IS NULL THEN NULL ELSE to_timestamp(t.started / 1000.0) END, t.cpu, t.mem, t.mode, t.restarts >= 3 AND t.status <> 'online', now()
           FROM unnest($3::text[], $4::int[], $5::int[], $6::text[], $7::int[], $8::int[], $9::float8[], $10::float8[], $11::float8[], $12::text[]) AS t(name, pm_id, pid, status, restarts, unstable, started, cpu, mem, mode)
           ON CONFLICT (server_id, owner, name) DO UPDATE SET pm_id = EXCLUDED.pm_id, pid = EXCLUDED.pid, status = EXCLUDED.status, restarts = EXCLUDED.restarts,
             unstable_restarts = EXCLUDED.unstable_restarts, started_at = EXCLUDED.started_at, cpu_percent = EXCLUDED.cpu_percent, memory_bytes = EXCLUDED.memory_bytes,
             exec_mode = EXCLUDED.exec_mode, crash_looping = EXCLUDED.crash_looping, updated_at = now()`,
          [serverId, owner, procs.map((p) => p.name as string), procs.map((p) => int(p.pmId)), procs.map((p) => int(p.pid)), procs.map((p) => str(p.status, 30) ?? "unknown"),
            procs.map((p) => int(p.restarts) ?? 0), procs.map((p) => int(p.unstableRestarts) ?? 0), procs.map((p) => numberOrNull(p.startedAt)), procs.map((p) => numberOrNull(p.cpuPercent)),
            procs.map((p) => numberOrNull(p.memoryBytes)), procs.map((p) => str(p.execMode, 30))],
        );
        await tx.query("DELETE FROM server_pm2_processes WHERE server_id = $1 AND owner = $2 AND NOT (name = ANY($3::text[]))", [serverId, owner, procs.map((p) => p.name as string)]);
        if (monitoring.processes) await ensurePm2Checks(tx, serverId, procs.filter((p) => p.status === "online" || (numberOrNull(p.restarts) ?? 0) >= 3).map((p) => ({ owner, name: p.name as string })), intervalSec);
      }
    }
    // Host inventory (agent 0.7.0+: Windows services / launchd jobs, top processes, tasks, volumes, ports, network, boot time).
    // Absent for older agents; a section whose collector failed is simply not pruned.
    if (body?.hostInventory !== undefined) await syncHostInventory(tx, serverId, parseHostInventory(body.hostInventory));
    // Custom metrics (StatsD listener in the agent): optional, backward compatible. Invalid entries are dropped, never fatal.
    if (body?.metrics !== undefined) {
      const { points, dropped } = parseAgentMetrics(body.metrics);
      if (dropped > 0) console.warn(JSON.stringify({ event: "agent_metrics_dropped", serverId, dropped }));
      try {
        await tx.query("SAVEPOINT agent_metrics");
        await storePoints(tx, `server:${serverId}`, serverId, points);
        await tx.query("RELEASE SAVEPOINT agent_metrics");
      } catch (metricsError) {
        await tx.query("ROLLBACK TO SAVEPOINT agent_metrics");
        console.error(JSON.stringify({ event: "agent_metrics_rejected", serverId, error: (metricsError as Error).message }));
      }
    }
    await tx.query("COMMIT");
    // A failing collector means that class of checks is NOT being evaluated for this server: say so loudly (a crashed
    // Docker daemon would otherwise raise no incident at all, because the agent has nothing to report).
    if (!dockerOk || !systemdOk) {
      await db.query(
        `INSERT INTO system_alerts (kind, message, detail) VALUES ($1, $2, $3) ON CONFLICT (kind) WHERE resolved_at IS NULL DO UPDATE SET message = EXCLUDED.message, detail = EXCLUDED.detail`,
        [`agent_collector:${serverId}`, `The agent on a monitored server cannot read ${!dockerOk ? "Docker" : "systemd"} state — those checks are NOT being evaluated.`, JSON.stringify({ serverId, docker: dockerOk, systemd: systemdOk })],
      ).catch(() => undefined);
    } else {
      await db.query("UPDATE system_alerts SET resolved_at = now() WHERE kind = $1 AND resolved_at IS NULL", [`agent_collector:${serverId}`]).catch(() => undefined);
    }
  } catch (error) {
    await tx.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    tx.release();
  }

  return NextResponse.json({ accepted: true, server: { id: result.rows[0].id, lastHeartbeat: result.rows[0].lastHeartbeat, sequence: result.rows[0].sequence }, credentialExpiresAt: result.rows[0].credentialExpiresAt, heartbeatIntervalSec: intervalSec });
}
