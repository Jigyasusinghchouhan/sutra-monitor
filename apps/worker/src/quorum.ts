// Pure quorum logic for multi-location checks. No I/O: unit-tested in tests/probe-quorum.test.ts.

export type LocationStatus = "ok" | "fail" | "unknown";
export type LocationObservation = { id: string; name: string; status: LocationStatus; latencyMs?: number | null; ageSec: number };
export type QuorumVerdict = {
  status: LocationStatus;
  /** Locations whose result was fresh enough to vote. */
  reporting: number;
  failing: number;
  /** Failures needed for the check to be DOWN. */
  required: number;
};

/** Majority of the reporting locations (2 of 3, 2 of 2, 1 of 1, 3 of 4). */
export function majority(reporting: number): number {
  return Math.floor(reporting / 2) + 1;
}

/**
 * A check is DOWN only when `quorum` (default: majority) of the locations that reported fresh results fail.
 * Stale results do not vote (an offline probe must neither fail nor vouch for a check); `unknown` results
 * do not vote either. A configured quorum larger than the number of reporting locations is clamped to it, so
 * losing a probe never makes a check impossible to fail.
 */
export function evaluateQuorum(observations: LocationObservation[], quorum: number | null | undefined, maxAgeSec: number): QuorumVerdict {
  const voters = observations.filter((o) => o.status !== "unknown" && o.ageSec <= maxAgeSec);
  const reporting = voters.length;
  if (reporting === 0) return { status: "unknown", reporting: 0, failing: 0, required: 0 };
  const failing = voters.filter((o) => o.status === "fail").length;
  const wanted = Number.isInteger(quorum) && (quorum as number) >= 1 ? (quorum as number) : majority(reporting);
  const required = Math.min(wanted, reporting);
  return { status: failing >= required ? "fail" : "ok", reporting, failing, required };
}
