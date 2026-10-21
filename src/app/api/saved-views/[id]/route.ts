import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { serializeViewState, validateViewName, validateViewState } from "@/lib/features/f10-views";
import { SAVED_VIEW_COLUMNS, SavedViewError, type SavedViewRow, clearOtherDefaults, inTransaction, toSavedViewDto, uniqueViolationMessage } from "@/lib/features/f10-saved-views-server";

export const runtime = "nodejs";

/**
 * F10: rename / overwrite state / mark default, and delete — only the caller's OWN view (viewers included:
 * views are personal). Another user's id behaves exactly like a missing one (404).
 *   PATCH  /api/saved-views/[id] { name?, state?, isDefault? } → { view }
 *   DELETE /api/saved-views/[id]                               → { deleted: true }
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("View not found.", 404);

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Invalid request body.", 400);

  let name: string | null = null;
  if (body.name !== undefined) {
    const parsed = validateViewName(body.name);
    if (!parsed.ok) return fail(parsed.error, 400);
    name = parsed.value;
  }
  let stateJson: string | null = null;
  if (body.state !== undefined) {
    const parsed = validateViewState(body.state);
    if (!parsed.ok) return fail(parsed.error, 400);
    stateJson = serializeViewState(parsed.value);
  }
  let isDefault: boolean | null = null;
  if (body.isDefault !== undefined) {
    if (typeof body.isDefault !== "boolean") return fail("isDefault must be a boolean.", 400);
    isDefault = body.isDefault;
  }
  if (name === null && stateJson === null && isDefault === null) return fail("Nothing to update.", 400);

  let row: SavedViewRow | undefined;
  try {
    row = await inTransaction(async (client) => {
      const owned = await client.query("SELECT table_key FROM saved_views WHERE id = $1 AND admin_id = $2 FOR UPDATE", [id, admin.id]);
      if (owned.rowCount !== 1) throw new SavedViewError("View not found.", 404);
      if (isDefault === true) await clearOtherDefaults(client, admin.id, owned.rows[0].table_key as string, id);
      const updated = await client.query(
        `UPDATE saved_views
            SET name = COALESCE($3::text, name), state = COALESCE($4::jsonb, state), is_default = COALESCE($5::boolean, is_default), updated_at = now()
          WHERE id = $1 AND admin_id = $2
          RETURNING ${SAVED_VIEW_COLUMNS}`,
        [id, admin.id, name, stateJson, isDefault],
      );
      return updated.rows[0] as SavedViewRow | undefined;
    });
  } catch (error) {
    if (error instanceof SavedViewError) return fail(error.message, error.status);
    const conflict = uniqueViolationMessage(error);
    if (conflict) return fail(conflict, 409);
    throw error;
  }

  if (!row) return fail("View not found.", 404);
  const view = toSavedViewDto(row);
  const fieldsChanged = [name !== null && "name", stateJson !== null && "state", isDefault !== null && "isDefault"].filter(Boolean);
  await logAudit({ actorId: admin.id, action: "saved_view.update", targetType: "saved_view", targetId: view.id, detail: { table: view.tableKey, name: view.name, isDefault: view.isDefault, fieldsChanged } });
  return ok({ view });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("View not found.", 404);

  const result = await db.query("DELETE FROM saved_views WHERE id = $1 AND admin_id = $2 RETURNING table_key, name", [id, admin.id]);
  if (result.rowCount !== 1) return fail("View not found.", 404);
  await logAudit({ actorId: admin.id, action: "saved_view.delete", targetType: "saved_view", targetId: id, detail: { table: result.rows[0].table_key, name: result.rows[0].name } });
  return ok({ deleted: true });
}
