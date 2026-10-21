import type { Pool } from "pg";
import { db } from "@/lib/db";

/** How far back the streak search looks. A check failing for longer than this reports the start of the window. */
export const DOWN_SINCE_LOOKBACK_DAYS = 30;

/**
 * For every CURRENTLY FAILING check in scope — one server's checks, or the serverless website/SSL checks — (active = enabled and not paused, not archived, not the internal
 * agent heartbeat, latest result in the window = 'fail' — the same rule as checkStatus() in src/lib/status.ts),
 * the start of its current failing streak: the first non-ok result after the latest ok result, or — with no ok
 * result in the window — the earliest result in the window.
 *
 * Every check_results access is a per-check LATERAL that walks idx (check_id, received_at DESC) and is bounded by
 * `received_at > now() - N days`, so daily partitions older than the window are pruned (now() is stable, so pruning
 * happens at executor start-up):
 *   latest    — index scan, newest first, LIMIT 1;
 *   last_ok   — index scan newest first filtered on status = 'ok', LIMIT 1 (stops at the first ok, i.e. after the
 *               current streak; at worst the whole window for a check that never recovered);
 *   first_bad — index range scan (received_at > last_ok) read oldest first, LIMIT 1.
 * The scope (which checks are considered) is a predicate on `c`; the lookback in days is the bind parameter `days`.
 */
function downSinceSql(scope: string, days: string): string {
  return `
  WITH failing AS (
    SELECT c.id
    FROM checks c
    JOIN LATERAL (
      SELECT x.status FROM check_results x
      WHERE x.check_id = c.id AND x.received_at > now() - make_interval(days => ${days}::int)
      ORDER BY x.received_at DESC LIMIT 1
    ) latest ON true
    WHERE ${scope} AND c.archived_at IS NULL AND c.enabled AND c.paused_at IS NULL
      AND c.check_type <> 'agent_heartbeat' AND latest.status = 'fail'
  )
  SELECT f.id AS "checkId", first_bad.received_at AS "since"
  FROM failing f
  LEFT JOIN LATERAL (
    SELECT x.received_at FROM check_results x
    WHERE x.check_id = f.id AND x.status = 'ok' AND x.received_at > now() - make_interval(days => ${days}::int)
    ORDER BY x.received_at DESC LIMIT 1
  ) last_ok ON true
  JOIN LATERAL (
    SELECT x.received_at FROM check_results x
    WHERE x.check_id = f.id AND x.status <> 'ok'
      AND x.received_at > COALESCE(last_ok.received_at, now() - make_interval(days => ${days}::int))
    ORDER BY x.received_at ASC LIMIT 1
  ) first_bad ON true`;
}

/** One server's checks. $1 = server id (uuid), $2 = lookback in days. */
export const DOWN_SINCE_SQL = downSinceSql("c.server_id = $1", "$2");

/** Check types the Websites page lists: serverless HTTP(S) and SSL checks (the DB constraint guarantees
 * server_id IS NULL for both; it is restated so the scope can never pick up a server check). */
export const WEBSITE_CHECK_TYPES = ["website", "ssl"] as const;

/** Every serverless website/SSL check. $1 = lookback in days. */
export const WEBSITE_DOWN_SINCE_SQL = downSinceSql(
  `c.server_id IS NULL AND c.check_type IN (${WEBSITE_CHECK_TYPES.map((t) => `'${t}'`).join(", ")})`,
  "$1",
);

type Queryable = Pick<Pool, "query">;

function lookback(days: number | undefined): number {
  return Math.max(1, Math.floor(days ?? DOWN_SINCE_LOOKBACK_DAYS));
}

function toMap(rows: unknown[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows as Array<{ checkId: string; since: Date | string }>) {
    out[row.checkId] = new Date(row.since).toISOString();
  }
  return out;
}

/** `{ [checkId]: iso }` for the server's currently failing checks. Unknown servers simply yield `{}`. */
export async function fetchDownSince(
  serverId: string,
  opts: { lookbackDays?: number; queryable?: Queryable } = {},
): Promise<Record<string, string>> {
  const q = opts.queryable ?? db;
  const result = await q.query(DOWN_SINCE_SQL, [serverId, lookback(opts.lookbackDays)]);
  return toMap(result.rows);
}

/** `{ [checkId]: iso }` for the currently failing serverless website/SSL checks (the Websites page). */
export async function fetchWebsiteDownSince(
  opts: { lookbackDays?: number; queryable?: Queryable } = {},
): Promise<Record<string, string>> {
  const q = opts.queryable ?? db;
  const result = await q.query(WEBSITE_DOWN_SINCE_SQL, [lookback(opts.lookbackDays)]);
  return toMap(result.rows);
}
