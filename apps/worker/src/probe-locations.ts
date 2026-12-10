import type { PoolClient } from "pg";
import type { Check } from "./incidents.js";
import type { ProbeResult } from "./extra-probes.js";
import { evaluateQuorum, type LocationObservation } from "./quorum.js";

export const PRIMARY_LOCATION_NAME = "Primary";
const RESULT_RETENTION_DAYS = Math.max(1, Number(process.env.RETENTION_RAW_RESULTS_DAYS ?? 3) || 3);
let lastPruneAt = 0;

/**
 * Folds the remote probe locations' latest results into the primary probe's result. A check with no assigned
 * locations is returned unchanged (single-location behaviour). Otherwise the returned status is the QUORUM
 * verdict, so incident logic downstream (consecutive failures in check_results) needs no change, and the
 * per-location breakdown is stored in `detail.locations` for the UI.
 */
export async function applyLocationQuorum(client: PoolClient, check: Check, primary: ProbeResult): Promise<ProbeResult> {
  const assigned = await client.query(
    `SELECT c.location_quorum AS "quorum", l.id, l.name, l.region
       FROM checks c
       JOIN check_probe_locations cpl ON cpl.check_id = c.id
       JOIN probe_locations l ON l.id = cpl.location_id AND l.revoked_at IS NULL
      WHERE c.id = $1`,
    [check.id],
  );
  if (assigned.rowCount === 0) return primary;
  const quorum = (assigned.rows[0].quorum as number | null) ?? null;
  const latest = await client.query(
    `SELECT DISTINCT ON (location_id) location_id AS "locationId", status, latency_ms AS "latencyMs",
            EXTRACT(EPOCH FROM (now() - received_at))::int AS "ageSec", detail
       FROM probe_results WHERE check_id = $1 AND location_id = ANY($2::uuid[])
      ORDER BY location_id, received_at DESC`,
    [check.id, assigned.rows.map((r) => r.id)],
  );
  const byLocation = new Map(latest.rows.map((r) => [r.locationId as string, r]));

  const observations: LocationObservation[] = [{ id: "primary", name: PRIMARY_LOCATION_NAME, status: primary.status, latencyMs: primary.latencyMs ?? null, ageSec: 0 }];
  const locations: Array<Record<string, unknown>> = [{ id: "primary", name: PRIMARY_LOCATION_NAME, status: primary.status, latencyMs: primary.latencyMs ?? null, error: primary.detail.error ?? null }];
  for (const l of assigned.rows) {
    const r = byLocation.get(l.id as string);
    observations.push({ id: l.id, name: l.name, status: (r?.status ?? "unknown") as LocationObservation["status"], latencyMs: r?.latencyMs ?? null, ageSec: r?.ageSec ?? Number.MAX_SAFE_INTEGER });
    locations.push({ id: l.id, name: l.name, region: l.region ?? null, status: r?.status ?? "unknown", latencyMs: r?.latencyMs ?? null, ageSec: r?.ageSec ?? null, error: (r?.detail as { error?: unknown } | undefined)?.error ?? null });
  }
  const verdict = evaluateQuorum(observations, quorum, Math.max(check.intervalSec * 3, 180));
  // No fresh vote at all can only mean the primary itself was unknown: keep its status rather than inventing one.
  const status = verdict.status === "unknown" ? primary.status : verdict.status;
  const detail: Record<string, unknown> = { ...primary.detail, locations, quorum: { required: verdict.required, failing: verdict.failing, reporting: verdict.reporting, configured: quorum } };
  if (status === "ok" && primary.status === "fail") {
    // The primary saw a failure that the other locations outvoted: keep it visible, but not as the check's error.
    detail.suppressedError = detail.error ?? "Primary location failed";
    delete detail.error;
  } else if (status === "fail" && !detail.error) {
    detail.error = `Down from ${verdict.failing} of ${verdict.reporting} locations (quorum ${verdict.required})`;
  }
  return { status, latencyMs: primary.latencyMs, detail };
}

/** Drops per-location results past the raw-result retention (at most once an hour). */
export async function pruneProbeResults(client: PoolClient, now = Date.now()): Promise<void> {
  if (now - lastPruneAt < 3_600_000) return;
  lastPruneAt = now;
  await client.query("DELETE FROM probe_results WHERE received_at < now() - make_interval(days => $1)", [RESULT_RETENTION_DAYS]);
}
