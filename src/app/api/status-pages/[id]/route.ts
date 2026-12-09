import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { insertItems, invalidateStatusPageCache, parsePageInput } from "@/lib/status-pages";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Status page not found.", 404);
  const parsed = parsePageInput(await request.json().catch(() => null), { requireSlug: false });
  if ("error" in parsed) return fail(parsed.error);
  const v = parsed.value;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query("SELECT slug FROM status_pages WHERE id = $1 FOR UPDATE", [id]);
    if (existing.rowCount !== 1) { await client.query("ROLLBACK"); return fail("Status page not found.", 404); }
    if (v.slug && v.slug !== existing.rows[0].slug) {
      const dup = await client.query("SELECT 1 FROM status_pages WHERE slug = $1 AND id <> $2", [v.slug, id]);
      if (dup.rowCount) { await client.query("ROLLBACK"); return fail("That slug is already in use.", 409); }
    }
    await client.query(
      `UPDATE status_pages SET slug = COALESCE($2, slug), title = COALESCE($3, title), description = CASE WHEN $4::boolean THEN $5 ELSE description END,
              published = COALESCE($6, published), updated_at = now() WHERE id = $1`,
      [id, v.slug ?? null, v.title ?? null, v.description !== undefined, v.description ?? null, v.published ?? null],
    );
    if (v.items) {
      await client.query("DELETE FROM status_page_items WHERE page_id = $1", [id]);
      if (!(await insertItems(client, id, v.items))) { await client.query("ROLLBACK"); return fail("One or more selected checks do not exist."); }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
  invalidateStatusPageCache();
  await logAudit({ actorId: authz.admin.id, action: "status_page.update", targetType: "status_page", targetId: id, detail: { fields: Object.keys(v) } });
  return ok({ id });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Status page not found.", 404);
  const result = await db.query("DELETE FROM status_pages WHERE id = $1 RETURNING slug", [id]);
  if (result.rowCount !== 1) return fail("Status page not found.", 404);
  invalidateStatusPageCache();
  await logAudit({ actorId: authz.admin.id, action: "status_page.delete", targetType: "status_page", targetId: id, detail: { slug: result.rows[0].slug } });
  return ok({ deleted: true });
}
