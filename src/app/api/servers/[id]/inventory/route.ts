import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { categorize } from "@/lib/components";

export const runtime = "nodejs";

/** Everything the agent reported for one server — containers, systemd units, PM2 processes — each tagged with its
 * category (service / docker / process / database), whether it is currently failing, and whether a check watches it. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const { id } = await params;

  const [containers, units, pm2, checks] = await Promise.all([
    db.query(`SELECT name, image, status, ports, health, cpu_percent::float8 AS "cpuPercent", mem_percent::float8 AS "memPercent", restart_count AS "restartCount", updated_at AS "updatedAt" FROM server_docker_containers WHERE server_id = $1 ORDER BY name`, [id]),
    db.query(`SELECT unit_type AS "unitType", name, active_state AS "activeState", enabled_state AS "enabledState", last_result AS "lastResult", restart_count AS "restartCount", crash_looping AS "crashLooping", updated_at AS "updatedAt" FROM server_systemd_units WHERE server_id = $1 ORDER BY name`, [id]),
    db.query(`SELECT owner, name, status, restarts, started_at AS "startedAt", cpu_percent AS "cpuPercent", memory_bytes::float8 AS "memoryBytes", exec_mode AS "execMode", crash_looping AS "crashLooping", updated_at AS "updatedAt" FROM server_pm2_processes WHERE server_id = $1 ORDER BY owner, name`, [id]),
    db.query(`SELECT c.id, c.check_type AS "checkType", c.config, c.enabled, c.paused_at AS "pausedAt" FROM checks c WHERE c.server_id = $1 AND c.archived_at IS NULL AND c.check_type IN ('systemd_service', 'systemd_timer', 'docker_container', 'pm2_process')`, [id]),
  ]);

  const checkFor = (type: string, key: string, value: string, owner?: string) =>
    (checks.rows as Array<{ id: string; checkType: string; config: Record<string, unknown>; enabled: boolean; pausedAt: string | null }>)
      .find((c) => c.checkType === type && c.config[key] === value && (owner === undefined || c.config.owner === owner));
  const monitored = (c: { enabled: boolean; pausedAt: string | null } | undefined) => Boolean(c && c.enabled && !c.pausedAt);

  return NextResponse.json({
    containers: (containers.rows as Array<{ name: string; image: string | null; status: string | null }>).map((r) => {
      const c = checkFor("docker_container", "container", r.name);
      const st = (r.status ?? "").toLowerCase();
      return { ...r, category: categorize("container", r.name, r.image), running: st.startsWith("up"), failed: st.includes("unhealthy") || st.startsWith("exited") || st.startsWith("dead"), checkId: c?.id ?? null, monitored: monitored(c) };
    }),
    units: (units.rows as Array<{ name: string; unitType: string; activeState: string | null; crashLooping: boolean; lastResult: string | null }>).map((r) => {
      const c = checkFor(r.unitType === "timer" ? "systemd_timer" : "systemd_service", "unit", r.name);
      const failed = r.activeState === "failed" || r.crashLooping || (r.unitType === "timer" && r.activeState === "active" && Boolean(r.lastResult) && r.lastResult !== "success");
      return { ...r, category: categorize(r.unitType === "timer" ? "timer" : "service", r.name), running: r.activeState === "active" && !failed, failed, checkId: c?.id ?? null, monitored: monitored(c) };
    }),
    pm2: (pm2.rows as Array<{ owner: string; name: string; status: string; crashLooping: boolean }>).map((r) => {
      const c = checkFor("pm2_process", "name", r.name, r.owner);
      return { ...r, category: categorize("pm2", r.name), running: r.status === "online" && !r.crashLooping, failed: r.status === "errored" || r.crashLooping, checkId: c?.id ?? null, monitored: monitored(c) };
    }),
  });
}
