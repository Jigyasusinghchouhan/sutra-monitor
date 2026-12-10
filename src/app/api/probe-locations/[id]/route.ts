import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

/** Removes a location: its credentials stop working at once and it is unassigned from every check. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query("UPDATE probe_locations SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING name", [id]);
    if (found.rowCount !== 1) { await client.query("ROLLBACK"); return fail("Probe location not found.", 404); }
    await client.query("UPDATE probe_credentials SET revoked_at = now() WHERE location_id = $1 AND revoked_at IS NULL", [id]);
    await client.query("UPDATE probe_enrollment_tokens SET used_at = now() WHERE location_id = $1 AND used_at IS NULL", [id]);
    await client.query("DELETE FROM check_probe_locations WHERE location_id = $1", [id]);
    await client.query("COMMIT");
    await logAudit({ actorId: authz.admin.id, action: "probe_location.delete", targetType: "probe_location", targetId: id, detail: { name: found.rows[0].name } });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
  return ok({ id });
}
