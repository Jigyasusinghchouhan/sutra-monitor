import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { invalidateStatusPageCache } from "@/lib/status-pages";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Incident not found.", 404);
  const result = await db.query(
    `SELECT u.id, u.body, u.is_public AS "isPublic", u.created_at AS "createdAt", a.email AS "authorEmail"
     FROM incident_updates u LEFT JOIN admins a ON a.id = u.author_id WHERE u.incident_id = $1 ORDER BY u.created_at ASC`,
    [id],
  );
  return ok({ updates: result.rows });
}

/** Adds a timeline note. isPublic=true also publishes the text (and only the text) on status pages that include this incident's check. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("incidents:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Incident not found.", 404);
  const body = await request.json().catch(() => null);
  const text = typeof body?.body === "string" ? body.body.trim() : "";
  if (text.length < 1 || text.length > 2000) return fail("An update must be 1-2000 characters.");
  if (body?.isPublic !== undefined && typeof body.isPublic !== "boolean") return fail("isPublic must be true or false.");
  const isPublic = body?.isPublic === true;
  const result = await db.query(
    `INSERT INTO incident_updates (incident_id, body, is_public, author_id) SELECT i.id, $2, $3, $4 FROM incidents i WHERE i.id = $1 RETURNING id, created_at AS "createdAt"`,
    [id, text, isPublic, authz.admin.id],
  );
  if (result.rowCount !== 1) return fail("Incident not found.", 404);
  if (isPublic) invalidateStatusPageCache();
  await logAudit({ actorId: authz.admin.id, action: "incident.update_add", targetType: "incident", targetId: id, detail: { updateId: result.rows[0].id, isPublic } });
  return ok({ id: result.rows[0].id, createdAt: result.rows[0].createdAt }, { status: 201 });
}
