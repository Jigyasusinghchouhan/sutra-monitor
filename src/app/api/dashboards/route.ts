import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { DASHBOARD_SELECT } from "@/lib/dashboards-server";
import { MAX_DASHBOARDS_PER_USER, validateDefinition, validateDescription, validateName } from "@/lib/dashboards";
import { TEMPLATE_INFO, TEMPLATE_KEYS, buildTemplate, type TemplateKey } from "@/lib/dashboard-templates";

export const runtime = "nodejs";

/**
 * GET  /api/dashboards → { dashboards } the caller's own plus those shared with everyone (definitions omitted from the list payload size concern: only counts).
 * POST /api/dashboards { name, description?, definition } or { template: "fleet"|"server"|"website", name? } → 201 { dashboard }
 * Dashboards are personal data like saved views: every signed-in user manages only their OWN; `shared` makes one read-only visible to others.
 */
export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const rows = await db.query(
    `SELECT d.id, d.owner_id AS "ownerId", a.email AS "ownerEmail", d.name, d.description, d.shared, (d.share_nonce IS NOT NULL) AS "hasShareLink",
            jsonb_array_length(d.definition->'widgets') AS "widgetCount", d.updated_at AS "updatedAt"
       FROM dashboards d LEFT JOIN admins a ON a.id = d.owner_id
      WHERE d.owner_id = $1 OR d.shared ORDER BY (d.owner_id = $1) DESC, lower(d.name) LIMIT 200`, [authz.admin.id]);
  return ok({ dashboards: rows.rows, templates: TEMPLATE_KEYS.map((key) => ({ key, ...TEMPLATE_INFO[key] })) });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Invalid request body.", 400);

  let rawDefinition: unknown = body.definition;
  let rawName: unknown = body.name;
  let rawDescription: unknown = body.description;
  if (body.template !== undefined) {
    if (typeof body.template !== "string" || !(TEMPLATE_KEYS as readonly string[]).includes(body.template)) return fail("Unknown template.", 400);
    const key = body.template as TemplateKey;
    const [servers, websites] = await Promise.all([
      db.query(`SELECT id, display_name AS name FROM servers WHERE revoked_at IS NULL AND status = 'active' ORDER BY display_name LIMIT 6`),
      db.query(`SELECT id, name FROM checks WHERE check_type = 'website' AND enabled AND archived_at IS NULL ORDER BY name LIMIT 6`),
    ]);
    rawDefinition = buildTemplate(key, { servers: servers.rows, websites: websites.rows });
    rawName = rawName ?? TEMPLATE_INFO[key].name;
    rawDescription = rawDescription ?? TEMPLATE_INFO[key].description;
  }
  const name = validateName(rawName); if (!name.ok) return fail(name.error, 400);
  const description = validateDescription(rawDescription); if (!description.ok) return fail(description.error, 400);
  const definition = validateDefinition(rawDefinition ?? { version: 1, vars: [], widgets: [] }); if (!definition.ok) return fail(definition.error, 400);

  const count = await db.query("SELECT count(*)::int AS n FROM dashboards WHERE owner_id = $1", [admin.id]);
  if ((count.rows[0]?.n ?? 0) >= MAX_DASHBOARDS_PER_USER) return fail(`You can have at most ${MAX_DASHBOARDS_PER_USER} dashboards.`, 409);

  const inserted = await db.query(
    `INSERT INTO dashboards (owner_id, name, description, definition) VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
    [admin.id, name.value, description.value, JSON.stringify(definition.value)]);
  const id = inserted.rows[0].id as string;
  await logAudit({ actorId: admin.id, action: "dashboard.create", targetType: "dashboard", targetId: id, detail: { name: name.value, template: body.template ?? null, widgets: definition.value.widgets.length } });
  return ok({ dashboard: { id, name: name.value } }, { status: 201 });
}
