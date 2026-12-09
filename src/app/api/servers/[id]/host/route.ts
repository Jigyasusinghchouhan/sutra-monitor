import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import type { HostDto } from "@/lib/api-types";

export const runtime = "nodejs";

/** Everything the agent reported about the machine itself: Windows services / macOS launchd jobs (with whether a check
 * watches each), top processes, scheduled tasks / cron, volumes, listening ports, network throughput and boot time. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);

  const [services, processes, tasks, volumes, ports, net, checks, server] = await Promise.all([
    db.query(`SELECT kind, name, display_name AS "displayName", state, start_type AS "startType", pid, last_exit AS "lastExit", updated_at AS "updatedAt" FROM server_host_services WHERE server_id = $1 ORDER BY name LIMIT 500`, [id]),
    db.query(`SELECT pid, name, cpu_percent AS "cpuPercent", mem_mb AS "memMb" FROM server_top_processes WHERE server_id = $1 ORDER BY rank LIMIT 50`, [id]),
    db.query(`SELECT kind, name, state, last_run AS "lastRun", last_result::float8 AS "lastResult", next_run AS "nextRun" FROM server_scheduled_tasks WHERE server_id = $1 ORDER BY name LIMIT 300`, [id]),
    db.query(`SELECT mount, label, fs_type AS "fsType", total_gb AS "totalGb", used_gb AS "usedGb", percent FROM server_volumes WHERE server_id = $1 ORDER BY mount LIMIT 64`, [id]),
    db.query(`SELECT address, port, process_name AS "processName", pid FROM server_listening_ports WHERE server_id = $1 ORDER BY port, address LIMIT 300`, [id]),
    db.query(`SELECT name, rx_bps AS "rxBps", tx_bps AS "txBps" FROM server_net_interfaces WHERE server_id = $1 ORDER BY name LIMIT 32`, [id]),
    db.query(`SELECT c.id, c.check_type AS "checkType", COALESCE(c.config->>'service', c.config->>'label') AS target, c.enabled, c.paused_at AS "pausedAt"
              FROM checks c WHERE c.server_id = $1 AND c.archived_at IS NULL AND c.check_type IN ('windows_service', 'launchd_job')`, [id]),
    db.query(`SELECT boot_time AS "bootTime", uptime_sec::float8 AS "uptimeSec", resources_updated_at AS "updatedAt" FROM servers WHERE id = $1 AND revoked_at IS NULL`, [id]),
  ]);
  if (server.rowCount !== 1) return fail("Server not found.", 404);

  const checkFor = new Map((checks.rows as Array<{ id: string; checkType: string; target: string; enabled: boolean; pausedAt: string | null }>).map((c) => [`${c.checkType}:${c.target}`, c] as const));
  const dto: HostDto = {
    services: (services.rows as Array<Record<string, unknown>>).map((r) => {
      const c = checkFor.get(`${r.kind}:${r.name}`);
      return { ...(r as Omit<HostDto["services"][number], "monitored" | "checkId">), monitored: Boolean(c && c.enabled && !c.pausedAt), checkId: c?.id ?? null };
    }),
    topProcesses: processes.rows as HostDto["topProcesses"],
    scheduledTasks: tasks.rows as HostDto["scheduledTasks"],
    volumes: volumes.rows as HostDto["volumes"],
    listeningPorts: ports.rows as HostDto["listeningPorts"],
    network: net.rows as HostDto["network"],
    bootTime: (server.rows[0].bootTime as string | null) ?? null,
    uptimeSec: (server.rows[0].uptimeSec as number | null) ?? null,
  };
  return ok(dto);
}
