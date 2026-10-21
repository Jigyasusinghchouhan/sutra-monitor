import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { MAX_VIEWS_PER_TABLE, serializeViewState, validateTableKey, validateViewName, validateViewState } from "@/lib/features/f10-views";
import { SAVED_VIEW_COLUMNS, SavedViewError, type SavedViewRow, clearOtherDefaults, inTransaction, toSavedViewDto, uniqueViolationMessage } from "@/lib/features/f10-saved-views-server";

export const runtime = "nodejs";

/**
 * F10 saved table views. Personal data: every signed-in user (viewers included) reads and writes only
 * their OWN views, so the permission is "session" and every query is scoped to the session's admin id.
 *   GET  /api/saved-views?table=servers   → { views: SavedViewDto[] }  (default first, then by name)
 *   POST /api/saved-views { table, name, state, isDefault? } → 201 { view }
 */
export async function GET(request: NextRequest) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const table = validateTableKey(request.nextUrl.searchParams.get("table"));
  if (!table.ok) return fail(table.error, 400);
  const result = await db.query(
    `SELECT ${SAVED_VIEW_COLUMNS} FROM saved_views WHERE admin_id = $1 AND table_key = $2 ORDER BY is_default DESC, lower(name), created_at`,
    [authz.admin.id, table.value],
  );
  return ok({ views: result.rows.map(toSavedViewDto) });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Invalid request body.", 400);

  const table = validateTableKey(body.table);
  if (!table.ok) return fail(table.error, 400);
  const name = validateViewName(body.name);
  if (!name.ok) return fail(name.error, 400);
  const state = validateViewState(body.state);
  if (!state.ok) return fail(state.error, 400);
  if (body.isDefault !== undefined && typeof body.isDefault !== "boolean") return fail("isDefault must be a boolean.", 400);
  const isDefault = body.isDefault === true;

  let row: SavedViewRow | undefined;
  try {
    row = await inTransaction(async (client) => {
      const count = await client.query("SELECT count(*)::int AS n FROM saved_views WHERE admin_id = $1 AND table_key = $2", [admin.id, table.value]);
      if ((count.rows[0]?.n ?? 0) >= MAX_VIEWS_PER_TABLE) throw new SavedViewError(`You can save at most ${MAX_VIEWS_PER_TABLE} views per table.`, 409);
      if (isDefault) await clearOtherDefaults(client, admin.id, table.value, null);
      const inserted = await client.query(
        `INSERT INTO saved_views (admin_id, table_key, name, state, is_default) VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING ${SAVED_VIEW_COLUMNS}`,
        [admin.id, table.value, name.value, serializeViewState(state.value), isDefault],
      );
      return inserted.rows[0] as SavedViewRow | undefined;
    });
  } catch (error) {
    if (error instanceof SavedViewError) return fail(error.message, error.status);
    const conflict = uniqueViolationMessage(error);
    if (conflict) return fail(conflict, 409);
    throw error;
  }

  if (!row) return fail("View not found.", 404);
  const view = toSavedViewDto(row);
  await logAudit({ actorId: admin.id, action: "saved_view.create", targetType: "saved_view", targetId: view.id, detail: { table: view.tableKey, name: view.name, isDefault: view.isDefault } });
  return ok({ view }, { status: 201 });
}
