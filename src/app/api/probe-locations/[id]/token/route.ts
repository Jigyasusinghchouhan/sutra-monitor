import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { createSecret, hashSecret } from "@/lib/agent-crypto";

export const runtime = "nodejs";
const TOKEN_MINUTES = 15;

/** Issues a fresh single-use enrollment token (re-enrolling replaces the probe's credential). */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  const location = await db.query("SELECT name FROM probe_locations WHERE id = $1 AND revoked_at IS NULL", [id]);
  if (location.rowCount !== 1) return fail("Probe location not found.", 404);
  const token = createSecret();
  await db.query("UPDATE probe_enrollment_tokens SET used_at = now() WHERE location_id = $1 AND used_at IS NULL", [id]);
  await db.query("INSERT INTO probe_enrollment_tokens (location_id, token_hash, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))", [id, hashSecret(token), TOKEN_MINUTES]);
  await logAudit({ actorId: authz.admin.id, action: "probe_location.token", targetType: "probe_location", targetId: id, detail: { name: location.rows[0].name } });
  return ok({ enrollmentToken: token, expiresInMinutes: TOKEN_MINUTES }, { status: 201 });
}
