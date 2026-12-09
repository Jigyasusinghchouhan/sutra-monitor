#!/usr/bin/env node
// Bulk-add website checks from a hostnames file (one per line). Idempotent: skips URLs already monitored.
//   node --env-file=.env.local scripts/add-websites.mjs hosts.txt [--dry-run]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const file = process.argv[2];
const dry = process.argv.includes("--dry-run");
if (!file) { console.error("usage: add-websites.mjs <hosts-file> [--dry-run]"); process.exit(2); }
const hosts = [...new Set(readFileSync(file, "utf8").split(/\s+/).map((h) => h.trim().toLowerCase()).filter(Boolean))];

let ssl = { rejectUnauthorized: false };
try { ssl = { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true }; } catch {}
const client = new pg.Client(process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL }
  : { host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, ssl });
await client.connect();
try {
  const existing = new Set((await client.query(
    "SELECT config->>'url' AS url FROM checks WHERE check_type = 'website' AND archived_at IS NULL")).rows.map((r) => r.url));
  let added = 0, skipped = 0;
  for (const host of hosts) {
    const url = `https://${host}/`;
    if (existing.has(url)) { skipped++; continue; }
    const config = { url, method: "GET", acceptedStatusCodes: "200-299", followRedirects: true, ignoreTlsErrors: false, timeoutMs: 10000 };
    if (!dry) await client.query(
      `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity, is_public)
       VALUES ('website', $1, NULL, $2, 60, 2, 2, 'critical', false)`, [host, JSON.stringify(config)]);
    added++;
  }
  console.log(`${dry ? "[dry-run] would add" : "added"} ${added}, skipped ${skipped} existing (of ${hosts.length} unique hosts)`);
} finally { await client.end(); }
