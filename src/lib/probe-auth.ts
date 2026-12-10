import { db } from "@/lib/db";
import { hashSecret } from "@/lib/agent-crypto";
import { bearerCredential } from "@/lib/agent-auth";

/** Check types a remote probe location can run (the probes in apps/worker/src that need no server-side state). */
export const PROBE_CHECK_TYPES = ["website", "ssl", "dns", "tcp"] as const;
/** A probe that has not contacted the server for this long is shown as offline. */
export const PROBE_ONLINE_WINDOW_SEC = 180;

/**
 * The ONE place a probe's bearer credential is resolved to a location. A credential only counts while it is
 * not revoked AND its location has not been revoked, and a successful call records the probe as seen.
 */
export async function resolveProbeLocationId(request: Request, probeVersion?: string | null): Promise<string | null> {
  const credential = bearerCredential(request);
  if (!credential) return null;
  const result = await db.query(
    `SELECT pc.location_id AS "locationId"
       FROM probe_credentials pc JOIN probe_locations l ON l.id = pc.location_id
      WHERE pc.credential_hash = $1 AND pc.revoked_at IS NULL AND l.revoked_at IS NULL`,
    [hashSecret(credential)],
  );
  const locationId = (result.rows[0]?.locationId as string | undefined) ?? null;
  if (locationId) {
    await db.query("UPDATE probe_locations SET last_seen_at = now(), probe_version = COALESCE($2, probe_version) WHERE id = $1", [locationId, probeVersion ? probeVersion.slice(0, 80) : null]);
  }
  return locationId;
}

export function parseQuorum(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === null || value === undefined || value === "") return { ok: true, value: null };
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 20 ? { ok: true, value: n } : { ok: false };
}
