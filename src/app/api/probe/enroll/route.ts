import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { logAudit } from "@/lib/audit";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/** A probe exchanges its single-use enrollment token for a bearer credential (same model as /api/agent/enroll). */
export async function POST(request: NextRequest) {
  const limited = rateLimit(`probe-enroll:${clientIp(request)}`, 10, 15 * 60_000);
  if (!limited.ok) return NextResponse.json({ error: "Too many enrollment attempts." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } });
  const body = await request.json().catch(() => null);
  const token = typeof body?.token === "string" ? body.token : "";
  const version = typeof body?.probeVersion === "string" ? body.probeVersion.slice(0, 80) : null;
  if (!token) return NextResponse.json({ error: "Enrollment token is required." }, { status: 400 });

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT t.id, t.location_id AS "locationId", l.name
         FROM probe_enrollment_tokens t JOIN probe_locations l ON l.id = t.location_id
        WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now() AND l.revoked_at IS NULL
        FOR UPDATE OF t`,
      [hashSecret(token)],
    );
    if (found.rowCount !== 1) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Enrollment token is invalid or expired." }, { status: 400 }); }
    const { id: tokenId, locationId, name } = found.rows[0] as { id: string; locationId: string; name: string };
    const credential = createSecret();
    // Re-enrolling supersedes every earlier credential of this location.
    await client.query("UPDATE probe_credentials SET revoked_at = now() WHERE location_id = $1 AND revoked_at IS NULL", [locationId]);
    await client.query("INSERT INTO probe_credentials (location_id, credential_hash) VALUES ($1, $2)", [locationId, hashSecret(credential)]);
    await client.query("UPDATE probe_enrollment_tokens SET used_at = now() WHERE id = $1", [tokenId]);
    await client.query("UPDATE probe_locations SET last_seen_at = now(), probe_version = $2 WHERE id = $1", [locationId, version]);
    await client.query("COMMIT");
    await logAudit({ actorId: null, action: "probe_location.enroll", targetType: "probe_location", targetId: locationId, detail: { name, probeVersion: version } });
    return NextResponse.json({ locationId, credential, protocolVersion: 1 }, { status: 201 });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
