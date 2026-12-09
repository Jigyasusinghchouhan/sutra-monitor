// F09 — pure logic for the critical-incident alert signal (no React, no DOM: unit-tested in
// tests/f09-alert-signal.test.ts). "Which incidents are new and critical" lives here.

/** The slice of IncidentDto the signal needs (IncidentDto satisfies it structurally). */
export type SignalIncident = {
  id: string;
  title: string;
  status: string;
  severity: string;
  serverName?: string | null;
  createdAt?: string;
};

/** Upper bound on remembered ids (GET /api/incidents returns ≤500, so this never drops a listed id). */
export const MAX_SEEN_IDS = 1000;

export const SEEN_STORAGE_KEY = "Sutra.alertSignal.seen";      // sessionStorage
export const MUTED_STORAGE_KEY = "Sutra.alertSignal.muted";    // localStorage, "1" = muted
export const DASHBOARD_STORAGE_KEY = "Sutra.alertSignal.dashboard"; // localStorage, "1" = on (default off)

/** How long the flash + toast stay up. */
export const SIGNAL_DURATION_MS = 10_000;

export function isOpenCritical(incident: Pick<SignalIncident, "status" | "severity">): boolean {
  return incident.status === "open" && incident.severity === "critical";
}

export type SignalDiff<T extends SignalIncident> = {
  /** New (never seen) open critical incidents, in the order the API listed them (newest first). */
  fresh: T[];
  /** The ids to remember from now on. */
  seen: string[];
};

/**
 * Compares the current incident list with the ids already seen.
 * - `previouslySeen === null` means "first load": everything currently listed is marked seen and nothing alerts.
 * - Otherwise every listed id becomes seen, and the unseen ones that are open + critical are returned as `fresh`.
 * Ids still listed are always kept; older ids are kept after them up to MAX_SEEN_IDS.
 */
export function diffCriticalIncidents<T extends SignalIncident>(incidents: readonly T[], previouslySeen: readonly string[] | null): SignalDiff<T> {
  const currentIds: string[] = [];
  const currentSet = new Set<string>();
  for (const incident of incidents) {
    if (typeof incident?.id !== "string" || currentSet.has(incident.id)) continue;
    currentSet.add(incident.id);
    currentIds.push(incident.id);
  }

  if (previouslySeen === null) return { fresh: [], seen: capSeen(currentIds, []) };

  const seenSet = new Set(previouslySeen);
  const fresh: T[] = [];
  const freshIds = new Set<string>();
  for (const incident of incidents) {
    if (typeof incident?.id !== "string" || seenSet.has(incident.id) || freshIds.has(incident.id)) continue;
    if (isOpenCritical(incident)) { fresh.push(incident); freshIds.add(incident.id); }
  }
  return { fresh, seen: capSeen(currentIds, previouslySeen) };
}

function capSeen(currentIds: readonly string[], older: readonly string[]): string[] {
  const out = [...currentIds];
  const have = new Set(out);
  // Keep the most recently remembered older ids (they're appended in order, so take from the end).
  const extra: string[] = [];
  for (let i = older.length - 1; i >= 0 && out.length + extra.length < MAX_SEEN_IDS; i--) {
    const id = older[i];
    if (typeof id !== "string" || have.has(id)) continue;
    have.add(id);
    extra.push(id);
  }
  extra.reverse();
  return [...extra, ...out];
}

/** Parses the stored seen-id list. Anything unreadable → null (treated as a first load: no alert storm). */
export function parseSeen(raw: string | null | undefined): string[] | null {
  if (raw == null || raw === "") return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return null;
    return value.filter((v): v is string => typeof v === "string");
  } catch {
    return null;
  }
}

/** Toast copy for one or more fresh incidents. */
export function describeFresh(fresh: readonly SignalIncident[]): { title: string; detail: string; href: string; more: number } | null {
  const first = fresh[0];
  if (!first) return null;
  return {
    title: first.title || "Critical incident",
    detail: first.serverName ? `on ${first.serverName}` : "",
    href: first.id === TEST_INCIDENT_ID ? "/incidents" : `/incidents/${encodeURIComponent(first.id)}`,
    more: fresh.length - 1,
  };
}

export const TEST_INCIDENT_ID = "f09-test";
