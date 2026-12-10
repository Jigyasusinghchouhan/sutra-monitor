import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { PROBE_CHECK_TYPES, resolveProbeLocationId } from "@/lib/probe-auth";

export const runtime = "nodejs";

/** The checks assigned to the calling probe location. Checks that use Basic auth are never assigned to remote
 * probes: their stored password must not leave the server. */
export async function GET(request: NextRequest) {
  const locationId = await resolveProbeLocationId(request, request.headers.get("x-probe-version"));
  if (!locationId) return NextResponse.json({ error: "A valid bearer credential is required." }, { status: 401 });
  const result = await db.query(
    `SELECT c.id, c.check_type AS "checkType", c.name, c.config - 'authPasswordCiphertext' - 'authUsername' AS config, c.interval_sec AS "intervalSec"
       FROM check_probe_locations cpl JOIN checks c ON c.id = cpl.check_id
      WHERE cpl.location_id = $1 AND c.enabled = true AND c.paused_at IS NULL AND c.archived_at IS NULL
        AND c.check_type = ANY($2::text[]) AND NOT (c.config ? 'authUsername')
      ORDER BY c.created_at ASC`,
    [locationId, [...PROBE_CHECK_TYPES]],
  );
  return NextResponse.json({ checks: result.rows });
}
