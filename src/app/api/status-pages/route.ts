import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { insertItems, invalidateStatusPageCache, parsePageInput } from "@/lib/status-pages";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const result = await db.query(
    `SELECT p.id, p.slug, p.title, p.description, p.published, p.updated_at AS "updatedAt",
            COALESCE(json_agg(json_build_object('checkId', i.check_id, 'displayName', i.display_name, 'checkName', c.name) ORDER BY i.position) FILTER (WHERE i.check_id IS NOT NULL), '[]') AS items
     FROM status_pages p
     LEFT JOIN status_page_items i ON i.page_id = p.id
     LEFT JOIN checks c ON c.id = i.check_id
     GROUP BY p.id ORDER BY p.title ASC`,
  );
  return ok({ pages: result.rows });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const parsed = parsePageInput(await request.json().catch(() => null), { requireSlug: true });
  if ("error" in parsed) return fail(parsed.error);
  const v = parsed.value;
  const client = await db.connect();
  let id: string;
  try {
    await client.query("BEGIN");
    const dup = await client.query("SELECT 1 FROM status_pages WHERE slug = $1", [v.slug]);
    if (dup.rowCount) { await client.query("ROLLBACK"); return fail("That slug is already in use.", 409); }
    const created = await client.query(
      `INSERT INTO status_pages (slug, title, description, published, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [v.slug, v.title, v.description ?? null, v.published ?? false, authz.admin.id],
    );
    id = created.rows[0].id;
    const valid = await insertItems(client, id, v.items ?? []);
    if (!valid) { await client.query("ROLLBACK"); return fail("One or more selected checks do not exist."); }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
  invalidateStatusPageCache();
  await logAudit({ actorId: authz.admin.id, action: "status_page.create", targetType: "status_page", targetId: id, detail: { slug: v.slug, items: v.items?.length ?? 0, published: v.published ?? false } });
  return ok({ id }, { status: 201 });
}
