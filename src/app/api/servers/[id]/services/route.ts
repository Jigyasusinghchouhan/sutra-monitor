import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { categorize } from "@/lib/components";
import { countComponents, pm2Status, resultMessage, serviceStatus, uptimeSince } from "@/lib/component-status";
import { loadChecks } from "@/lib/server-checks";
import { UUID_RE } from "@/lib/server-config";
import { COMPONENT_STATUS } from "@/lib/status";
import type { ServiceDto } from "@/lib/api-types";
import type { WithSnooze } from "@/lib/features/f04-types";

export const runtime = "nodejs";
const KINDS = ["service", "timer", "process"];

/** systemd services + timers and PM2 processes (kind=process) of one server. ?status= and ?kind= filter; counts cover the kind filter but not the status filter. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("tv:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const status = request.nextUrl.searchParams.get("status");
  const kind = request.nextUrl.searchParams.get("kind");
  if (status && !(status in COMPONENT_STATUS)) return fail("status must be running, failed or stopped.");
  if (kind && !KINDS.includes(kind)) return fail("kind must be service, timer or process.");

  const [units, pm2, checks] = await Promise.all([
    db.query(`SELECT unit_type AS "unitType", name, active_state AS "activeState", enabled_state AS "enabledState", last_result AS "lastResult", restart_count AS "restartCount", crash_looping AS "crashLooping", updated_at AS "updatedAt"
              FROM server_systemd_units WHERE server_id = $1 ORDER BY name`, [id]),
    db.query(`SELECT owner, name, status, restarts, started_at AS "startedAt", crash_looping AS "crashLooping", updated_at AS "updatedAt" FROM server_pm2_processes WHERE server_id = $1 ORDER BY owner, name`, [id]),
    loadChecks({ serverId: id }),
  ]);
  const checkFor = new Map(checks.map((c) => [`${c.checkType}:${c.target}`, c]));
  const errorOf = (c: ReturnType<typeof checkFor.get>) => (c?.status === "failing" ? resultMessage(c.latestDetail) : null);

  const all: Array<ServiceDto & WithSnooze> = [
    ...(units.rows as Array<Record<string, unknown>>).map((u): ServiceDto & WithSnooze => {
      const timer = u.unitType === "timer";
      const check = checkFor.get(`${timer ? "systemd_timer" : "systemd_service"}:${u.name}`);
      const st = serviceStatus(u.unitType as string, u.activeState as string | null, Boolean(u.crashLooping), u.lastResult as string | null, u.enabledState as string | null);
      return {
        kind: timer ? "timer" : "service", name: u.name as string, owner: null, status: st, rawState: u.activeState as string | null, enabledState: u.enabledState as string | null,
        restartCount: u.restartCount as number | null, uptime: null, error: st === "failed" ? errorOf(check) ?? (timer && u.lastResult ? `last run: ${u.lastResult}` : null) : null,
        category: categorize(timer ? "timer" : "service", u.name as string), monitored: Boolean(check?.enabled), checkId: check?.id ?? null, updatedAt: u.updatedAt as string, snoozedUntil: check?.snoozedUntil ?? undefined,
      };
    }),
    ...(pm2.rows as Array<Record<string, unknown>>).map((p): ServiceDto & WithSnooze => {
      const check = checkFor.get(`pm2_process:${p.owner}/${p.name}`);
      const st = pm2Status(p.status as string, Boolean(p.crashLooping));
      return {
        kind: "process", name: p.name as string, owner: p.owner as string, status: st, rawState: p.status as string, enabledState: null, restartCount: p.restarts as number | null,
        uptime: st === "running" ? uptimeSince(p.startedAt as string | null) : null, error: st === "failed" ? errorOf(check) ?? (p.status as string) : null,
        category: categorize("pm2", p.name as string), monitored: Boolean(check?.enabled), checkId: check?.id ?? null, updatedAt: p.updatedAt as string, snoozedUntil: check?.snoozedUntil ?? undefined,
      };
    }),
  ];
  const ofKind = kind ? all.filter((s) => s.kind === kind) : all;
  return ok({ services: status ? ofKind.filter((s) => s.status === status) : ofKind, counts: countComponents(ofKind.map((s) => s.status)) });
}
