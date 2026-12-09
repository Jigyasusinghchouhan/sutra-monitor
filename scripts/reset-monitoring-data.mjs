// Resets the monitoring data to "websites only": removes every server and everything attached to it, every non-website check
// with its results and incidents, and the activity feed. KEEPS: website + SSL checks (with their results, incidents and
// notifications), users/sessions/settings/thresholds/notification channels/maintenance state, and the (append-only) audit log.
// Celery/Flower is configured in apps/flower-monitor, not in the database, so it is untouched.
// Dry run unless --apply. Take a backup first (scripts/backup-db.sh). Safe to re-run: every step is idempotent.
//   node scripts/reset-monitoring-data.mjs [--apply]     (load env with scripts/lib/load-env.sh, never `source` env files)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const apply = process.argv.includes("--apply");
const ssl = { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true };
const pool = new pg.Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, ssl, max: 1 });
const KEEP = ["website", "ssl"];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const one = async (sql, p = []) => (await pool.query(sql, p)).rows[0];

try {
  const doomed = (await pool.query("SELECT id FROM checks WHERE NOT (check_type = ANY($1))", [KEEP])).rows.map((r) => r.id);
  const tablesWith = async (col) => (await pool.query(
    `SELECT c.table_name t FROM information_schema.columns c JOIN pg_class k ON k.relname = c.table_name AND k.relnamespace = 'public'::regnamespace
      WHERE c.table_schema = 'public' AND c.column_name = $1 AND NOT k.relispartition AND k.relkind IN ('r','p') AND c.table_name NOT IN ('checks','servers','audit_log') ORDER BY 1`, [col])).rows.map((r) => r.t);
  const byCheck = await tablesWith("check_id"), byServer = await tablesWith("server_id");
  log(`non-website checks to remove: ${doomed.length}; tables keyed by check_id: ${byCheck.join(", ")}; by server_id: ${byServer.join(", ")}`);
  const servers = (await one("SELECT count(*)::int n FROM servers")).n;
  const incidents = (await one("SELECT count(*)::int n FROM incidents i JOIN checks c ON c.id = i.check_id WHERE NOT (c.check_type = ANY($1))", [KEEP])).n;
  log(`servers to remove: ${servers}; incidents to remove: ${incidents}; keeping: ${(await one("SELECT count(*)::int n FROM checks WHERE check_type = ANY($1)", [KEEP])).n} website/ssl checks`);
  if (!apply) { log("DRY RUN — nothing changed. Re-run with --apply."); process.exit(0); }

  // 1. notifications + incidents of the doomed checks (incident_reports cascade).
  await pool.query("DELETE FROM notifications WHERE incident_id IN (SELECT i.id FROM incidents i WHERE i.check_id = ANY($1))", [doomed]);
  log("notifications removed");
  await pool.query("DELETE FROM incidents WHERE check_id = ANY($1)", [doomed]); log("incidents removed");
  // 2. everything keyed by check_id, in batches (check_results is huge and partitioned).
  for (const t of byCheck.filter((x) => x !== "incidents" && x !== "notifications")) {
    for (let i = 0; i < doomed.length; i += 25) {
      await pool.query(`DELETE FROM "${t}" WHERE check_id = ANY($1)`, [doomed.slice(i, i + 25)]);
      if (t === "check_results" && (i / 25) % 10 === 0) log(`  ${t}: ${i}/${doomed.length} checks`);
    }
    log(`${t} cleared`);
  }
  // 3. the checks themselves.
  await pool.query("DELETE FROM checks WHERE id = ANY($1)", [doomed]); log("checks removed");
  // 4. kept website checks must not point at a server that is about to go.
  await pool.query("UPDATE checks SET server_id = NULL WHERE server_id IS NOT NULL"); 
  // 5. everything keyed by server_id, then the servers.
  for (const t of byServer.filter((x) => !byCheck.includes(x) || x === "maintenance_windows")) {
    if (t === "maintenance_windows") { await pool.query("DELETE FROM maintenance_windows WHERE server_id IS NOT NULL"); }
    else await pool.query(`DELETE FROM "${t}"`);
    log(`${t} cleared`);
  }
  await pool.query("DELETE FROM enrollment_tokens WHERE used_by_server IS NOT NULL"); log("used enrollment tokens removed");
  await pool.query("DELETE FROM servers"); log("servers removed");
  await pool.query("DELETE FROM system_alerts"); log("system_alerts cleared");
  const left = await one("SELECT (SELECT count(*) FROM servers)::int servers, (SELECT count(*) FROM checks)::int checks, (SELECT count(*) FROM incidents)::int incidents");
  log("DONE", JSON.stringify(left));
} finally { await pool.end(); }
