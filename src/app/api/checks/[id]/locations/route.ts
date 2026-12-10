import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { PROBE_CHECK_TYPES, PROBE_ONLINE_WINDOW_SEC, parseQuorum } from "@/lib/probe-auth";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Per-location status and latency for one check, plus the assignment and quorum settings. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Check not found.", 404);
  const check = await db.query(`SELECT check_type AS "checkType", location_quorum AS quorum FROM checks WHERE id = $1`, [id]);
  if (check.rowCount !== 1) return fail("Check not found.", 404);
  const locations = await db.query(
    `SELECT l.id, l.name, l.region, (cpl.check_id IS NOT NULL) AS assigned,
            (l.last_seen_at IS NOT NULL AND l.last_seen_at > now() - make_interval(secs => $2)) AS online,
            r.status, r.latency_ms AS "latencyMs", r.received_at AS "receivedAt", r.detail->>'error' AS error
       FROM probe_locations l
       LEFT JOIN check_probe_locations cpl ON cpl.location_id = l.id AND cpl.check_id = $1
       LEFT JOIN LATERAL (SELECT status, latency_ms, received_at, detail FROM probe_results pr WHERE pr.check_id = $1 AND pr.location_id = l.id ORDER BY received_at DESC LIMIT 1) r ON true
      WHERE l.revoked_at IS NULL ORDER BY l.name ASC`,
    [id, PROBE_ONLINE_WINDOW_SEC],
  );
  // The primary location's own view is recorded inside the latest combined result.
  const latest = await db.query(
    `SELECT received_at AS "receivedAt", status, detail->'quorum' AS quorum, (SELECT l FROM jsonb_array_elements(detail->'locations') l WHERE l->>'id' = 'primary' LIMIT 1) AS primary
       FROM check_results WHERE check_id = $1 AND source = 'worker' ORDER BY received_at DESC LIMIT 1`,
    [id],
  );
  const row = latest.rows[0] as { receivedAt: string; status: string; quorum: unknown; primary: { status?: string; latencyMs?: number | null; error?: string | null } | null } | undefined;
  return ok({
    supported: (PROBE_CHECK_TYPES as readonly string[]).includes(check.rows[0].checkType),
    quorum: check.rows[0].quorum as number | null,
    locations: locations.rows,
    primary: row ? { status: row.primary?.status ?? row.status, latencyMs: row.primary?.latencyMs ?? null, error: row.primary?.error ?? null, receivedAt: row.receivedAt } : null,
    verdict: row ? { status: row.status, ...(row.quorum && typeof row.quorum === "object" ? row.quorum : {}) } : null,
  });
}

/** Replaces the check's probe-location assignment and quorum. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("checks:write"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Check not found.", 404);
  const body = await request.json().catch(() => null) as { locationIds?: unknown; quorum?: unknown } | null;
  const locationIds = Array.isArray(body?.locationIds) ? [...new Set(body.locationIds.filter((v): v is string => typeof v === "string" && UUID_RE.test(v)))] : null;
  if (!locationIds || locationIds.length > 20) return fail("locationIds must be a list of up to 20 location ids.");
  const quorum = parseQuorum(body?.quorum);
  if (!quorum.ok) return fail("Quorum must be a whole number from 1 to 20, or empty for a majority.");
  if (quorum.value !== null && quorum.value > locationIds.length + 1) return fail("Quorum cannot exceed the number of locations (including Primary).");

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const check = await client.query(`SELECT check_type AS "checkType", name FROM checks WHERE id = $1 AND archived_at IS NULL FOR UPDATE`, [id]);
    if (check.rowCount !== 1) { await client.query("ROLLBACK"); return fail("Check not found.", 404); }
    if (locationIds.length > 0 && !(PROBE_CHECK_TYPES as readonly string[]).includes(check.rows[0].checkType)) {
      await client.query("ROLLBACK"); return fail(`Probe locations support ${PROBE_CHECK_TYPES.join(", ")} checks only.`);
    }
    if (locationIds.length > 0) {
      const valid = await client.query("SELECT count(*)::int AS n FROM probe_locations WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL", [locationIds]);
      if (valid.rows[0].n !== locationIds.length) { await client.query("ROLLBACK"); return fail("One or more probe locations do not exist."); }
    }
    await client.query("DELETE FROM check_probe_locations WHERE check_id = $1", [id]);
    if (locationIds.length > 0) await client.query("INSERT INTO check_probe_locations (check_id, location_id) SELECT $1, unnest($2::uuid[])", [id, locationIds]);
    await client.query("UPDATE checks SET location_quorum = $2 WHERE id = $1", [id, locationIds.length === 0 ? null : quorum.value]);
    await client.query("COMMIT");
    await logAudit({ actorId: authz.admin.id, action: "check.locations.update", targetType: "check", targetId: id, detail: { name: check.rows[0].name, locationIds, quorum: quorum.value } });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
  return ok({ id, locationIds, quorum: locationIds.length === 0 ? null : quorum.value });
}
