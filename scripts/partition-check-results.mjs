#!/usr/bin/env node
// One-time, online cutover of check_results to the daily-partitioned table created by migration 032.
//   1. pre-create partitions for the whole existing data range (+ a week ahead)
//   2. copy history in id-ordered batches while the old table keeps serving traffic (no long locks)
//   3. short exclusive-lock window: copy the delta, fix the id sequence, swap names, set the flag
// The old table is kept as check_results_legacy; nothing is destroyed. Drop it yourself after you
// have verified the new table (instructions are printed at the end). Safe to re-run: if the cutover
// already happened it exits; an interrupted copy resumes from the highest copied id.
//   node scripts/partition-check-results.mjs [--dry-run] [--batch 50000]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const batch = Number(args[args.indexOf("--batch") + 1]) || 50_000;

function config() {
  if (process.env.DATABASE_URL) return { connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === "disable" ? false : undefined };
  let ssl = { rejectUnauthorized: false };
  try { ssl = { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true }; } catch {}
  return { host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, ssl };
}

const client = new pg.Client(config());
await client.connect();
const one = async (sql, params) => (await client.query(sql, params)).rows[0];
const COLS = "id, check_id, status, latency_ms, detail, agent_sequence, agent_timestamp, source, idempotency_key, received_at";

try {
  const flag = await one("SELECT value FROM maintenance_state WHERE name = 'check_results_partitioned'");
  if (flag?.value === "true") { console.log("already partitioned — nothing to do"); process.exit(0); }
  if (!(await one("SELECT to_regclass('check_results_v2') AS t")).t) throw new Error("check_results_v2 missing — apply migration 032 first");

  const range = await one("SELECT min(received_at)::date AS lo, max(received_at)::date AS hi, count(*)::bigint AS n, max(id) AS max_id FROM check_results");
  console.log(`legacy rows: ${range.n}, range ${range.lo?.toISOString?.().slice(0, 10) ?? "-"} .. ${range.hi?.toISOString?.().slice(0, 10) ?? "-"}`);
  const lo = (range.lo ?? new Date()).toISOString().slice(0, 10);
  if (dryRun) { console.log("dry run: would create partitions from", lo, "and copy", range.n, "rows"); process.exit(0); }

  const created = await one("SELECT ensure_result_partitions('check_results_v2'::regclass, $1::date, (CURRENT_DATE + 7), 'check_results') AS n", [lo]);
  console.log(`partitions created: ${created.n}`);

  // resumable, batched copy while the old table stays live
  let last = Number((await one("SELECT COALESCE(max(id), 0) AS m FROM check_results_v2")).m);
  for (;;) {
    const r = await client.query(
      `WITH b AS (SELECT ${COLS} FROM check_results WHERE id > $1 ORDER BY id LIMIT $2),
            ins AS (INSERT INTO check_results_v2 (${COLS}) SELECT ${COLS} FROM b RETURNING id)
       SELECT count(*)::int AS n, max(id) AS max_id FROM ins`,
      [last, batch],
    );
    if (r.rows[0].n === 0) break;
    last = Number(r.rows[0].max_id);
    console.log(`copied up to id ${last}`);
  }

  // cutover
  await client.query("SET lock_timeout = '15s'");
  await client.query("BEGIN");
  try {
    await client.query("LOCK TABLE check_results IN ACCESS EXCLUSIVE MODE");
    // Sequence ids are assigned at INSERT, not commit: a transaction holding a lower id can commit after the batch
    // scan passed it. Re-scan a generous margin below `last` and skip anything already copied.
    const delta = await client.query(`INSERT INTO check_results_v2 (${COLS}) SELECT ${COLS} FROM check_results WHERE id > $1 ORDER BY id ON CONFLICT (id, received_at) DO NOTHING`, [Math.max(0, last - 1_000_000)]);
    // Every legacy row must exist in the new table (the new one may hold MORE if retention deleted old legacy rows meanwhile).
    const missing = await one("SELECT count(*) AS n FROM check_results l WHERE NOT EXISTS (SELECT 1 FROM check_results_v2 v WHERE v.id = l.id AND v.received_at = l.received_at)");
    if (Number(missing.n) > 0) throw new Error(`${missing.n} legacy rows are missing from the new table — aborting, nothing changed`);
    const counts = await one("SELECT (SELECT count(*) FROM check_results_v2) AS b");
    await client.query("SELECT setval(pg_get_serial_sequence('check_results_v2', 'id'), GREATEST((SELECT max(id) FROM check_results_v2), 1))");
    await client.query("ALTER TABLE check_results RENAME TO check_results_legacy");
    await client.query("ALTER TABLE check_results_v2 RENAME TO check_results");
    await client.query("INSERT INTO maintenance_state (name, value) VALUES ('check_results_partitioned', 'true') ON CONFLICT (name) DO UPDATE SET value = 'true', updated_at = now()");
    await client.query("COMMIT");
    console.log(`cutover complete (delta rows: ${delta.rowCount}, total: ${counts.b})`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
  console.log("Old data kept in check_results_legacy. After verifying the dashboard for a few days:  DROP TABLE check_results_legacy;");
} finally {
  await client.end().catch(() => undefined);
}
