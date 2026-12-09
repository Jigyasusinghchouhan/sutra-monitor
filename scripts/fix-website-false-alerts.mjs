// Stops FALSE website alerts without hiding real ones. For every currently-failing website check it asks "why":
//   * resolves to a private (LAN) address  -> this host can never reach it: PAUSE the check (reversible)
//   * answers with HTTP 4xx (API root, auth wall) -> the server is up: accept 200-499 for that check (5xx/timeouts still alert)
//   * anything else (no answer, 5xx, TLS) -> left alone: that alert is real or needs a human decision
// Dry run unless --apply. Before-state is written to a JSON file so it can be undone. Uses the same DB connection as
// scripts/migrate.mjs; load env with scripts/lib/load-env.sh, never `source` env files.
//   node scripts/fix-website-false-alerts.mjs [--apply] [--undo <file>]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import dns from "node:dns/promises";
import pg from "pg";

const apply = process.argv.includes("--apply");
const undoFile = process.argv.includes("--undo") ? process.argv[process.argv.indexOf("--undo") + 1] : null;
const ssl = { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true };
const pool = new pg.Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, ssl, max: 1 });
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.)/.test(ip);

try {
  if (undoFile) {
    const before = JSON.parse(readFileSync(undoFile, "utf8"));
    for (const b of before) await pool.query(`UPDATE checks SET config = $2::jsonb, paused_at = $3, updated_at = now() WHERE id = $1`, [b.id, JSON.stringify(b.config), b.paused_at]);
    console.log(`Restored ${before.length} checks from ${undoFile}.`); process.exit(0);
  }
  const rows = (await pool.query(`
    SELECT c.id, c.name, c.config, c.paused_at FROM checks c
    JOIN LATERAL (SELECT status FROM check_results x WHERE x.check_id = c.id AND x.received_at > now() - interval '1 day' ORDER BY received_at DESC LIMIT 1) r ON true
    WHERE c.check_type = 'website' AND c.archived_at IS NULL AND c.enabled AND c.paused_at IS NULL AND r.status <> 'ok' ORDER BY c.name`)).rows;
  const pause = [], accept = [], left = [];
  for (const r of rows) {
    let host = ""; try { host = new URL(r.config.url).hostname; } catch {}
    let ip = null; try { ip = (await dns.lookup(host)).address; } catch {}
    if (ip && isPrivate(ip)) { pause.push(r); continue; }
    let code = "000";
    try { code = execFileSync("curl", ["-s", "-m", "8", "-o", "/dev/null", "-w", "%{http_code}", r.config.url], { encoding: "utf8" }).trim(); } catch {}
    if (/^4\d\d$/.test(code)) accept.push(r); else left.push({ name: r.name, why: ip ? `HTTP ${code}` : "no DNS" });
  }
  console.log(`\nPAUSE (private network, unreachable from here): ${pause.length}\n  ${pause.map((r) => r.name).join("\n  ")}`);
  console.log(`\nACCEPT 200-499 (server answers 4xx = up): ${accept.length}\n  ${accept.map((r) => r.name).join("\n  ")}`);
  console.log(`\nLEFT ALONE (alert stays; real or needs a decision): ${left.length}\n  ${left.map((l) => `${l.name} (${l.why})`).join("\n  ")}`);
  if (!apply) { console.log("\nDry run. Re-run with --apply."); process.exit(0); }
  const file = `fix-website-false-alerts.before.${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(file, JSON.stringify([...pause, ...accept].map((r) => ({ id: r.id, name: r.name, config: r.config, paused_at: r.paused_at })), null, 1));
  if (pause.length) await pool.query(`UPDATE checks SET paused_at = now(), updated_at = now() WHERE id = ANY($1::uuid[])`, [pause.map((r) => r.id)]);
  if (accept.length) await pool.query(`UPDATE checks SET config = jsonb_set(config, '{acceptedStatusCodes}', '"200-499"'), updated_at = now() WHERE id = ANY($1::uuid[])`, [accept.map((r) => r.id)]);
  await pool.query(`INSERT INTO audit_log (action, target_type, detail) VALUES ('check.bulk_fix_false_alerts', 'check', $1::jsonb)`, [JSON.stringify({ paused: pause.length, accepted4xx: accept.length, undoFile: file })]);
  console.log(`\nApplied. Undo with: node scripts/fix-website-false-alerts.mjs --undo ${file}`);
} finally { await pool.end(); }
