// Second pass for scripts/rebuild-monitor-db.mjs: copies what changed in the SOURCE database since the first copy
// (new website results, new/changed incidents and their notifications, new status events). Idempotent; run it again
// right after the app is stopped, just before the swap.   node scripts/rebuild-catchup.mjs --target monitor_db_new
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const target = process.argv[process.argv.indexOf("--target") + 1];
if (!target || !/^[a-z0-9_]+$/i.test(target)) { console.error("Usage: --target <new_database_name>"); process.exit(1); }
const ssl = process.env.DB_SSL === "disable" ? false : { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true };
const mk = (database) => new pg.Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database, ssl, max: 1 });
const src = mk(process.env.DB_DATABASE), dst = mk(target);
const KEEP = "ARRAY['website','ssl']";
const K = `check_id IN (SELECT id FROM checks WHERE check_type = ANY(${KEEP}))`;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const cols = async (pool, t) => (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", [t])).rows.map((r) => r.column_name);

async function copy(t, where, conflict) {
  const { rows } = await src.query(`SELECT * FROM "${t}" WHERE ${where}`);
  for (let i = 0; i < rows.length; i += 4000) {
    await dst.query(`INSERT INTO "${t}" SELECT * FROM jsonb_populate_recordset(NULL::"${t}", $1::jsonb) ${conflict}`, [JSON.stringify(rows.slice(i, i + 4000))]);
  }
  log(`${t}: ${rows.length} rows checked/copied`);
}
try {
  const maxRes = (await dst.query("SELECT COALESCE(max(id), 0)::text m FROM check_results")).rows[0].m;
  await copy("check_results", `${K} AND id > ${maxRes} AND received_at > now() - interval '7 days'`, "ON CONFLICT DO NOTHING");
  const ic = (await cols(dst, "incidents")).filter((c) => c !== "id");
  await copy("incidents", K, `ON CONFLICT (id) DO UPDATE SET ${ic.map((c) => `"${c}" = EXCLUDED."${c}"`).join(", ")}`);
  await copy("notifications", `incident_id IN (SELECT i.id FROM incidents i WHERE i.${K})`, "ON CONFLICT DO NOTHING");
  const maxEv = (await dst.query("SELECT COALESCE(max(id), 0)::text m FROM status_events")).rows[0].m;
  await copy("status_events", `server_id IS NULL AND id > ${maxEv}`, "ON CONFLICT DO NOTHING");
  for (const [t, col] of [["check_results", "id"], ["status_events", "id"]]) await dst.query(`SELECT setval(pg_get_serial_sequence('${t}','${col}'), GREATEST((SELECT COALESCE(max(${col}),1) FROM "${t}"),1))`);
  log("catch-up done");
} finally { await src.end(); await dst.end(); }
