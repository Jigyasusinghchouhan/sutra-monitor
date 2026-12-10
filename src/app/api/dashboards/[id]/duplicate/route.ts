import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { canView, loadDashboard } from "@/lib/dashboards-server";
import { MAX_DASHBOARDS_PER_USER } from "@/lib/dashboards";

export const runtime = "nodejs";

/** POST /api/dashboards/[id]/duplicate → 201 { dashboard }: a private copy owned by the caller (works on shared dashboards too). */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Dashboard not found.", 404);
  const source = await loadDashboard(id);
  if (!source || !canView(source, admin.id)) return fail("Dashboard not found.", 404);
  const count = await db.query("SELECT count(*)::int AS n FROM dashboards WHERE owner_id = $1", [admin.id]);
  if ((count.rows[0]?.n ?? 0) >= MAX_DASHBOARDS_PER_USER) return fail(`You can have at most ${MAX_DASHBOARDS_PER_USER} dashboards.`, 409);
  const name = `${source.name} (copy)`.slice(0, 100);
  const inserted = await db.query(
    "INSERT INTO dashboards (owner_id, name, description, definition) VALUES ($1, $2, $3, $4::jsonb) RETURNING id",
    [admin.id, name, source.description, JSON.stringify(source.definition)]);
  const newId = inserted.rows[0].id as string;
  await logAudit({ actorId: admin.id, action: "dashboard.duplicate", targetType: "dashboard", targetId: newId, detail: { from: id, name } });
  return ok({ dashboard: { id: newId, name } }, { status: 201 });
}
