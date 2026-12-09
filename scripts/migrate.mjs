#!/usr/bin/env node
// Migration runner with a ledger (schema_migrations): id, checksum, applied_at, success, duration.
//   node scripts/migrate.mjs                      apply pending migrations in filename order
//   node scripts/migrate.mjs --status             show ledger vs files, exit 1 on drift
//   node scripts/migrate.mjs --baseline-through 030_log_requests.sql
//                                                 record existing files up to that id as applied WITHOUT running them
//                                                 (one-time adoption of a database migrated by hand)
// Each migration runs in its own transaction; a failure rolls it back and is recorded. A file that was
// edited after being applied is refused (checksum drift) — add a new migration instead.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");
const args = process.argv.slice(2);
const baselineIdx = args.indexOf("--baseline-through");
const baselineThrough = baselineIdx >= 0 ? args[baselineIdx + 1] : null;
const statusOnly = args.includes("--status");

function config() {
  if (process.env.DATABASE_URL) return { connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === "disable" ? false : undefined };
  let ssl = { rejectUnauthorized: false };
  try { ssl = { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true }; } catch {}
  return { host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, ssl };
}

const sha = (text) => createHash("sha256").update(text).digest("hex");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

const client = new pg.Client(config());
await client.connect();
try {
  await client.query("SET lock_timeout = '10s'"); // never queue behind a long query while holding locks that block writers
  await client.query("SELECT pg_advisory_lock(847291004)");
  const hasLedger = (await client.query("SELECT to_regclass('schema_migrations') AS t")).rows[0].t !== null;
  if (statusOnly && !hasLedger) {
    console.log("NO LEDGER: this database has not been adopted yet. If it was migrated by hand, run:\n  node scripts/migrate.mjs --baseline-through <last applied file>");
    process.exit(1);
  }
  if (!hasLedger && !baselineThrough) {
    const existing = (await client.query("SELECT to_regclass('servers') AS t")).rows[0].t;
    if (existing) { console.error("Refusing to run: this database already has tables but no migration ledger (it was migrated by hand).\nRecord what is already applied first:  node scripts/migrate.mjs --baseline-through 030_log_requests.sql"); process.exit(1); }
  }
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    success BOOLEAN NOT NULL, duration_ms INTEGER, baselined BOOLEAN NOT NULL DEFAULT false, error TEXT)`);
  const ledger = new Map((await client.query("SELECT id, checksum, success FROM schema_migrations")).rows.map((r) => [r.id, r]));

  let drift = 0;
  for (const id of files) {
    const row = ledger.get(id);
    if (row?.success && row.checksum !== sha(readFileSync(join(dir, id), "utf8"))) { console.error(`CHECKSUM DRIFT: ${id} was modified after being applied`); drift += 1; }
  }
  if (statusOnly) {
    for (const id of files) console.log(`${ledger.get(id)?.success ? "applied " : "PENDING "} ${id}`);
    process.exit(drift > 0 ? 1 : 0);
  }
  if (drift > 0) process.exit(1);

  if (baselineThrough) {
    for (const id of files) {
      if (id > baselineThrough || ledger.has(id)) continue;
      await client.query("INSERT INTO schema_migrations (id, checksum, success, baselined) VALUES ($1, $2, true, true)", [id, sha(readFileSync(join(dir, id), "utf8"))]);
      console.log(`baselined ${id}`);
    }
    process.exit(0);
  }

  for (const id of files) {
    if (ledger.get(id)?.success) continue;
    const sql = readFileSync(join(dir, id), "utf8");
    const started = Date.now();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(
        `INSERT INTO schema_migrations (id, checksum, success, duration_ms) VALUES ($1, $2, true, $3)
         ON CONFLICT (id) DO UPDATE SET checksum = $2, success = true, duration_ms = $3, applied_at = now(), error = NULL`,
        [id, sha(sql), Date.now() - started],
      );
      await client.query("COMMIT");
      console.log(`applied ${id} (${Date.now() - started}ms)`);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      await client.query(
        `INSERT INTO schema_migrations (id, checksum, success, error) VALUES ($1, $2, false, $3)
         ON CONFLICT (id) DO UPDATE SET success = false, error = $3`,
        [id, sha(sql), String(error.message).slice(0, 1000)],
      );
      console.error(`FAILED ${id}: ${error.message}`);
      process.exit(1);
    }
  }
  console.log("migrations up to date");
} finally {
  await client.end().catch(() => undefined);
}
