import { NextRequest } from "next/server";
import { authorize, roleHas } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { clampTimelineLimit } from "@/lib/features/f06-timeline";
import { loadServerTimeline } from "@/lib/features/f06-timeline-query";

export const runtime = "nodejs";

/** F06: the last `limit` (1-200, default 50) changes on one server — status_events + incidents + agent_commands + audit_log,
 * newest first. audit_log rows and actor emails are only included for roles holding audit:read. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const limit = clampTimelineLimit(request.nextUrl.searchParams.get("limit"));
  const timeline = await loadServerTimeline(id, limit, { privileged: roleHas(authz.admin.role, "audit:read") });
  return timeline ? ok(timeline) : fail("Server not found.", 404);
}
