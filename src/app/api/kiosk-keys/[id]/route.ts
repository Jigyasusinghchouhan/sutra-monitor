import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { revokeKioskKey } from "@/lib/kiosk";
import { UUID_RE } from "@/lib/server-config";

export const runtime = "nodejs";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("users:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Key not found.", 404);
  if (!(await revokeKioskKey(id))) return fail("Key not found or already revoked.", 404);
  await logAudit({ actorId: authz.admin.id, action: "kiosk_key.revoke", targetType: "kiosk_key", targetId: id });
  return ok({ revoked: true });
}
