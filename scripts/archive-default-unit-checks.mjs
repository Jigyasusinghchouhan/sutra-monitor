// One-off cleanup: archives systemd checks that the heartbeat auto-created for stock Linux units BEFORE default units were
// excluded. Conservative: only checks with the exact auto-provision signature (config is just {"unit": ...}, thresholds 2/2,
// severity critical). Archiving is reversible (archived_at). Dry run unless --apply.
//   node --experimental-strip-types scripts/archive-default-unit-checks.mjs [--apply]
// Connects like scripts/migrate.mjs (DATABASE_URL, or DB_* + certs/rds-global-bundle.pem); load env via scripts/lib/load-env.sh, never `source` .env files.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { isDefaultOsUnit } from "../src/lib/default-units.ts";

const apply = process.argv.includes("--apply");
function connection() {
  if (process.env.DATABASE_URL) return { connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === "disable" ? false : undefined };
  let ssl;
  try { ssl = { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true }; }
  catch { if (process.env.DB_ALLOW_UNVERIFIED_TLS !== "true") throw new Error("certs/rds-global-bundle.pem missing (set DB_ALLOW_UNVERIFIED_TLS=true to skip verification)"); ssl = { rejectUnauthorized: false }; }
  return { host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, ssl };
}
const pool = new pg.Pool({ ...connection(), max: 1 });
try {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.check_type, c.config->>'unit' AS unit, s.display_name AS server
       FROM checks c JOIN servers s ON s.id = c.server_id
      WHERE c.check_type IN ('systemd_service', 'systemd_timer') AND c.archived_at IS NULL
        AND c.failure_threshold = 2 AND c.recovery_threshold = 2 AND c.severity = 'critical'
        AND (SELECT count(*) FROM jsonb_object_keys(c.config)) = 1 AND c.config ? 'unit'`);
  const hits = rows.filter((r) => isDefaultOsUnit(r.unit));
  const byServer = new Map();
  for (const r of hits) byServer.set(r.server, (byServer.get(r.server) ?? 0) + 1);
  console.log(`${hits.length} auto-created default-unit check(s) of ${rows.length} candidates`);
  for (const [server, n] of byServer) console.log(`  ${server}: ${n}`);
  if (process.argv.includes("--list")) {
    console.log("WOULD ARCHIVE:", hits.map((r) => r.unit).sort().join(" "));
    console.log("KEPT:", rows.filter((r) => !isDefaultOsUnit(r.unit)).map((r) => r.unit).sort().join(" "));
  }
  if (!apply) console.log("Dry run. Re-run with --apply to archive them.");
  else if (hits.length) {
    const res = await pool.query(`UPDATE checks SET archived_at = now(), updated_at = now() WHERE id = ANY($1::uuid[]) AND archived_at IS NULL`, [hits.map((r) => r.id)]);
    console.log(`Archived ${res.rowCount}.`);
  }
} finally { await pool.end(); }
