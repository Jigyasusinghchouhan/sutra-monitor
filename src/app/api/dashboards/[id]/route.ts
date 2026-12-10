import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { canView, loadDashboard } from "@/lib/dashboards-server";
import { validateDefinition, validateDescription, validateName } from "@/lib/dashboards";
import { shareKey, signShareToken } from "@/lib/dashboard-token";

export const runtime = "nodejs";

/**
 * GET    /api/dashboards/[id]  → { dashboard, isOwner, shareToken? } (owner, or anyone when shared)
 * PATCH  /api/dashboards/[id] { name?, description?, shared?, definition? } → { dashboard } (owner only)
 * DELETE /api/dashboards/[id]  → { deleted: true } (owner only)
 * A dashboard you cannot see behaves exactly like a missing one (404).
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Dashboard not found.", 404);
  const d = await loadDashboard(id);
  if (!d || !canView(d, authz.admin.id)) return fail("Dashboard not found.", 404);
  const isOwner = d.ownerId === authz.admin.id;
  const { shareNonce, ...dashboard } = d;
  return ok({ dashboard, isOwner, shareToken: isOwner && shareNonce ? signShareToken(d.id, shareNonce, shareKey()) : null });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Dashboard not found.", 404);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Invalid request body.", 400);

  let name: string | null = null, description: string | null = null, definitionJson: string | null = null, shared: boolean | null = null;
  if (body.name !== undefined) { const r = validateName(body.name); if (!r.ok) return fail(r.error, 400); name = r.value; }
  if (body.description !== undefined) { const r = validateDescription(body.description); if (!r.ok) return fail(r.error, 400); description = r.value; }
  if (body.definition !== undefined) { const r = validateDefinition(body.definition); if (!r.ok) return fail(r.error, 400); definitionJson = JSON.stringify(r.value); }
  if (body.shared !== undefined) { if (typeof body.shared !== "boolean") return fail("shared must be a boolean.", 400); shared = body.shared; }
  if (name === null && description === null && definitionJson === null && shared === null) return fail("Nothing to update.", 400);

  const updated = await db.query(
    `UPDATE dashboards SET name = COALESCE($3::text, name), description = COALESCE($4::text, description),
            definition = COALESCE($5::jsonb, definition), shared = COALESCE($6::boolean, shared), updated_at = now()
      WHERE id = $1 AND owner_id = $2 RETURNING id, name`,
    [id, admin.id, name, description, definitionJson, shared]);
  if (updated.rowCount !== 1) return fail("Dashboard not found.", 404);
  const fieldsChanged = [name !== null && "name", description !== null && "description", definitionJson !== null && "definition", shared !== null && "shared"].filter(Boolean);
  await logAudit({ actorId: admin.id, action: "dashboard.update", targetType: "dashboard", targetId: id, detail: { name: updated.rows[0].name, fieldsChanged, ...(shared !== null ? { shared } : {}) } });
  return ok({ dashboard: { id, name: updated.rows[0].name as string } });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Dashboard not found.", 404);
  const result = await db.query("DELETE FROM dashboards WHERE id = $1 AND owner_id = $2 RETURNING name", [id, authz.admin.id]);
  if (result.rowCount !== 1) return fail("Dashboard not found.", 404);
  await logAudit({ actorId: authz.admin.id, action: "dashboard.delete", targetType: "dashboard", targetId: id, detail: { name: result.rows[0].name } });
  return ok({ deleted: true });
}
