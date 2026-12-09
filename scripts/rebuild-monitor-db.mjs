#!/usr/bin/env node
// Builds a FRESH copy of the monitor database next to the old one and copies over only what is worth keeping:
//   website + SSL checks (with their last 7 days of results, hourly rollups, incidents, reports, notifications),
//   users + live sessions, notification settings, thresholds, SLA, maintenance windows/state, saved views, audit log,
//   and website-only status events.
// Everything server-related (servers, agents, inventory, resource metrics, non-website checks/results/incidents) is left behind.
// The OLD database is never modified or dropped. Swapping the two is a separate, deliberate step (see the runbook comment below).
//   node scripts/rebuild-monitor-db.mjs --target monitor_db_new [--apply]      dry run unless --apply
// Source = DB_* env (load with scripts/lib/load-env.sh, never `source` env files). DB_SSL=disable for a local test database.
//
// Swap (app down for a minute or two), with web + worker stopped and no other clients connected:
//   ALTER DATABASE monitor_db RENAME TO monitor_db_old;  ALTER DATABASE monitor_db_new RENAME TO monitor_db;
// Rollback: stop web + worker, rename them back, start them. monitor_db_old is dropped only by a human, later.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import pg from "pg";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const target = args[args.indexOf("--target") + 1];
if (!target || target.startsWith("--") || !/^[a-z0-9_]+$/i.test(target)) { console.error("Usage: --target <new_database_name> [--apply]"); process.exit(1); }
const source = process.env.DB_DATABASE;
if (!source || source === target) { console.error("DB_DATABASE (source) must be set and differ from --target."); process.exit(1); }
const KEEP = ["website", "ssl"];
const RESULT_DAYS = 7;
const BATCH = 4000;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function cfg(database) {
  const ssl = process.env.DB_SSL === "disable" ? false : { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true };
  return { host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database, ssl, max: 2 };
}

// What to copy, in foreign-key order. `where` runs on the SOURCE; `set` overrides columns; `clear` empties seeded rows in the target first.
const K = `check_id IN (SELECT id FROM checks WHERE check_type = ANY($1))`;
const PLAN = [
  { t: "admins", clear: true },
  { t: "admin_sessions", where: "expires_at > now()" },
  { t: "alert_subscriptions", clear: true },
  { t: "notification_settings", clear: true },
  { t: "resource_thresholds", clear: true },
  { t: "sla_settings", clear: true },
  { t: "saved_views" },
  { t: "checks", where: "check_type = ANY($1)", set: { server_id: null } },
  { t: "maintenance_windows", where: `server_id IS NULL AND (check_id IS NULL OR ${K})`, clear: true },
  { t: "maintenance_suppressions", where: K },
  { t: "check_results", where: `${K} AND received_at > now() - interval '${RESULT_DAYS} days'`, order: "id" },
  { t: "check_result_hourly", where: K },
  { t: "incidents", where: K },
  { t: "incident_reports", where: `incident_id IN (SELECT i.id FROM incidents i WHERE i.${K})` },
  { t: "notifications", where: `incident_id IN (SELECT i.id FROM incidents i WHERE i.${K})` },
  { t: "incident_deletion_log" },
  { t: "status_events", where: "server_id IS NULL", order: "id" },
  { t: "audit_log", order: "id" },
];

const src = new pg.Pool(cfg(source));
try {
  const keepChecks = (await src.query("SELECT count(*)::int n FROM checks WHERE check_type = ANY($1)", [KEEP])).rows[0].n;
  log(`source ${source}: ${keepChecks} website/SSL checks to keep; new database: ${target}`);
  if (!apply) { log("DRY RUN — nothing created. Re-run with --apply."); process.exit(0); }

  // 1. new empty database (CREATE DATABASE cannot run inside a transaction).
  const exists = (await src.query("SELECT 1 FROM pg_database WHERE datname = $1", [target])).rowCount > 0;
  if (exists) { console.error(`Database ${target} already exists; refusing to reuse it. Drop it yourself or pick another name.`); process.exit(1); }
  await src.query(`CREATE DATABASE "${target}"`); log(`created ${target}`);

  // 2. schema = the app's own migrations, so it is exactly what the code expects.
  const mig = spawnSync(process.env.NODE_BIN ?? "/usr/bin/node", ["scripts/migrate.mjs"], { env: { ...process.env, DB_DATABASE: target, ...(process.env.DB_SSL === "disable" ? { DATABASE_URL: `postgres://${process.env.DB_USERNAME}:${process.env.DB_PASSWORD}@${process.env.DB_HOST}:${process.env.DB_PORT ?? 5432}/${target}`, DATABASE_SSL: "disable" } : {}) }, encoding: "utf8" });
  if (mig.status !== 0) { console.error(mig.stdout, mig.stderr); throw new Error("migrations failed on the new database"); }
  log("migrations applied:", mig.stdout.trim().split("\n").slice(-1)[0]);

  const dst = new pg.Pool(cfg(target));
  try {
    // 3. partitions for the days being copied (+ ahead), and the flag the worker/deploy check.
    await dst.query("SELECT ensure_result_partitions('check_results'::regclass, (current_date - $1::int - 1), (current_date + 10))", [RESULT_DAYS]);
    await dst.query("INSERT INTO maintenance_state (name, value) VALUES ('check_results_partitioned', 'true') ON CONFLICT (name) DO UPDATE SET value = 'true', updated_at = now()");

    // 4. copy.
    const counts = [];
    for (const step of PLAN) {
      if (step.clear) await dst.query(`DELETE FROM "${step.t}"`);
      const client = await src.connect();
      let copied = 0;
      try {
        await client.query("BEGIN READ ONLY");
        await client.query(`DECLARE c NO SCROLL CURSOR FOR SELECT * FROM "${step.t}"${step.where ? ` WHERE ${step.where}` : ""}${step.order ? ` ORDER BY ${step.order}` : ""}`.replace("$1", "ARRAY['website','ssl']"));
        for (;;) {
          const { rows } = await client.query(`FETCH FORWARD ${BATCH} FROM c`);
          if (rows.length === 0) break;
          if (step.set) for (const r of rows) Object.assign(r, step.set);
          await dst.query(`INSERT INTO "${step.t}" SELECT * FROM jsonb_populate_recordset(NULL::"${step.t}", $1::jsonb)`, [JSON.stringify(rows)]);
          copied += rows.length;
          if (copied % (BATCH * 10) === 0) log(`  ${step.t}: ${copied}`);
        }
        await client.query("COMMIT");
      } finally { client.release(); }
      counts.push([step.t, copied]);
      log(`${step.t}: ${copied} rows`);
    }

    // 5. sequences continue after the copied ids.
    const serials = (await dst.query(`SELECT c.table_name t, c.column_name col, pg_get_serial_sequence(format('%I.%I', c.table_schema, c.table_name), c.column_name) seq
      FROM information_schema.columns c WHERE c.table_schema = 'public' AND pg_get_serial_sequence(format('%I.%I', c.table_schema, c.table_name), c.column_name) IS NOT NULL`)).rows;
    for (const s of serials) await dst.query(`SELECT setval($1, GREATEST(COALESCE((SELECT max("${s.col}") FROM "${s.t}"), 0), 1), (SELECT max("${s.col}") IS NOT NULL FROM "${s.t}"))`, [s.seq]);
    await dst.query("ANALYZE");

    // 6. verify against the source.
    let bad = 0;
    for (const [t, copied] of counts) {
      const step = PLAN.find((p) => p.t === t);
      const want = (await src.query(`SELECT count(*)::int n FROM "${t}"${step.where ? ` WHERE ${step.where.replace("$1", "ARRAY['website','ssl']")}` : ""}`)).rows[0].n;
      const have = (await dst.query(`SELECT count(*)::int n FROM "${t}"`)).rows[0].n;
      if (want !== have) { bad++; log(`MISMATCH ${t}: source ${want} vs new ${have}`); }
    }
    log(bad === 0 ? "VERIFIED: every copied table matches the source." : `${bad} table(s) do not match — do NOT swap.`);
    process.exitCode = bad === 0 ? 0 : 2;
  } finally { await dst.end(); }
} finally { await src.end(); }
