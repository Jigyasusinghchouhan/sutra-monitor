import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { revokeMetricToken } from "@/lib/custom-metrics-store";

export const runtime = "nodejs";

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail("Invalid token id.");
  const revoked = await revokeMetricToken(id);
  if (!revoked) return fail("Token not found or already revoked.", 404);
  await logAudit({ actorId: authz.admin.id, action: "metric_token.revoke", targetType: "metric_token", targetId: id, detail: revoked });
  return ok({ id, revoked: true });
}
