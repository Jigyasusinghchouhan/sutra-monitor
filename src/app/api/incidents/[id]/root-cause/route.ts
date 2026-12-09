import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sets (or clears, with an empty string) the incident's short root-cause statement. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("incidents:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Incident not found.", 404);
  const body = await request.json().catch(() => null);
  if (typeof body?.rootCause !== "string") return fail("rootCause must be text (empty to clear).");
  const text = body.rootCause.trim();
  if (text.length > 2000) return fail("Root cause must be at most 2000 characters.");
  const result = await db.query(
    `UPDATE incidents SET root_cause = $2, root_cause_updated_at = now() WHERE id = $1 RETURNING id`,
    [id, text || null],
  );
  if (result.rowCount !== 1) return fail("Incident not found.", 404);
  await logAudit({ actorId: authz.admin.id, action: "incident.root_cause", targetType: "incident", targetId: id, detail: { cleared: !text } });
  return ok({ rootCause: text || null });
}
