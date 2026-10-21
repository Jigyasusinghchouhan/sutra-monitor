import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { categorize } from "@/lib/components";
import { countComponents, dockerStatus, resultMessage } from "@/lib/component-status";
import { loadChecks } from "@/lib/server-checks";
import { UUID_RE } from "@/lib/server-config";
import { COMPONENT_STATUS } from "@/lib/status";
import type { DockerDto } from "@/lib/api-types";
import type { WithSnooze } from "@/lib/features/f04-types";

export const runtime = "nodejs";

/** Containers the agent reported for one server, with a normalised status (running / failed / stopped). ?status= filters; counts are unfiltered. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("tv:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const status = request.nextUrl.searchParams.get("status");
  if (status && !(status in COMPONENT_STATUS)) return fail("status must be running, failed or stopped.");

  const [rows, checks] = await Promise.all([
    db.query(`SELECT name, image, status, health, ports, cpu_percent::float8 AS "cpuPercent", mem_percent::float8 AS "memPercent", restart_count AS "restartCount", updated_at AS "updatedAt"
              FROM server_docker_containers WHERE server_id = $1 ORDER BY name`, [id]),
    loadChecks({ serverId: id }),
  ]);
  const checkFor = new Map(checks.filter((c) => c.checkType === "docker_container").map((c) => [c.target, c]));
  const all: Array<DockerDto & WithSnooze> = (rows.rows as Array<Record<string, unknown>>).map((r) => {
    const raw = (r.status as string | null) ?? null;
    const st = dockerStatus(raw, r.health as string | null, r.restartCount as number | null);
    const check = checkFor.get(r.name as string);
    const up = raw?.match(/^Up (.*?)(?: \(.*\))?$/);
    return {
      name: r.name as string, image: r.image as string | null, status: st, rawStatus: raw, health: r.health as string | null, ports: r.ports as string | null,
      cpuPercent: r.cpuPercent as number | null, memPercent: r.memPercent as number | null, restartCount: r.restartCount as number | null,
      uptime: up ? up[1] : null, error: st === "failed" ? (check?.status === "failing" ? resultMessage(check.latestDetail) : null) ?? raw : null,
      category: categorize("container", r.name as string, r.image as string | null), monitored: Boolean(check?.enabled), checkId: check?.id ?? null, updatedAt: r.updatedAt as string, snoozedUntil: check?.snoozedUntil ?? undefined,
    };
  });
  const containers = status ? all.filter((c) => c.status === status) : all;
  return ok({ containers, counts: countComponents(all.map((c) => c.status)) });
}
