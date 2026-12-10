import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { DEFAULT_SHARE_DAYS, MAX_SHARE_DAYS, reportSecret, signReportToken } from "@/lib/report-token";
import { resolveRange, type RangePreset } from "../../../../../apps/worker/src/sla-math";

export const runtime = "nodejs";

/** POST { range, from?, to?, days? } -> { path, expiresAt }. Admin only: the link exposes check and server names without a login. */
export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const body = (await request.json().catch(() => null)) as { range?: RangePreset; from?: string; to?: string; days?: number } | null;
  if (!body) return fail("Invalid request body.");
  const range = resolveRange(body.range ?? "month", new Date(), { from: body.from, to: body.to });
  if ("error" in range) return fail(range.error);
  const days = Number.isFinite(body.days) ? Math.min(MAX_SHARE_DAYS, Math.max(1, Math.round(body.days as number))) : DEFAULT_SHARE_DAYS;
  const exp = Date.now() + days * 86_400_000;
  const token = signReportToken({ from: range.start.toISOString(), to: range.end.toISOString(), exp }, reportSecret());
  await logAudit({ actorId: authz.admin.id, action: "report.share_link_create", targetType: "report", detail: { from: range.start.toISOString(), to: range.end.toISOString(), expiresAt: new Date(exp).toISOString() } });
  return ok({ path: `/shared-report/${token}`, expiresAt: new Date(exp).toISOString() }, { status: 201 });
}
