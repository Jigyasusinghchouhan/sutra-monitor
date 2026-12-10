import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { PROBE_ONLINE_WINDOW_SEC } from "@/lib/probe-auth";

export const runtime = "nodejs";
const ENROLLMENT_TOKEN_MINUTES = 15;

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const result = await db.query(
    `SELECT l.id, l.name, l.region, l.probe_version AS "probeVersion", l.last_seen_at AS "lastSeenAt", l.created_at AS "createdAt",
            (l.last_seen_at IS NOT NULL AND l.last_seen_at > now() - make_interval(secs => $1)) AS online,
            EXISTS (SELECT 1 FROM probe_credentials pc WHERE pc.location_id = l.id AND pc.revoked_at IS NULL) AS enrolled,
            (SELECT count(*)::int FROM check_probe_locations cpl WHERE cpl.location_id = l.id) AS "checkCount"
       FROM probe_locations l WHERE l.revoked_at IS NULL ORDER BY l.name ASC`,
    [PROBE_ONLINE_WINDOW_SEC],
  );
  return ok({ locations: result.rows });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const body = await request.json().catch(() => null) as { name?: unknown; region?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const region = typeof body?.region === "string" && body.region.trim() ? body.region.trim() : null;
  if (!name || name.length > 80) return fail("Name is required (up to 80 characters).");
  if (region && region.length > 80) return fail("Region is too long (up to 80 characters).");
  if (name.toLowerCase() === "primary") return fail("\"Primary\" is reserved for the built-in location.");

  const client = await db.connect();
  let id: string;
  const token = createSecret();
  try {
    await client.query("BEGIN");
    const dup = await client.query("SELECT 1 FROM probe_locations WHERE lower(name) = lower($1) AND revoked_at IS NULL", [name]);
    if (dup.rowCount) { await client.query("ROLLBACK"); return fail("A probe location with that name already exists.", 409); }
    const created = await client.query("INSERT INTO probe_locations (name, region, created_by) VALUES ($1, $2, $3) RETURNING id", [name, region, authz.admin.id]);
    id = created.rows[0].id as string;
    await client.query(
      "INSERT INTO probe_enrollment_tokens (location_id, token_hash, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))",
      [id, hashSecret(token), ENROLLMENT_TOKEN_MINUTES],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
  await logAudit({ actorId: authz.admin.id, action: "probe_location.create", targetType: "probe_location", targetId: id, detail: { name, region } });
  return ok({ id, enrollmentToken: token, expiresInMinutes: ENROLLMENT_TOKEN_MINUTES }, { status: 201 });
}
