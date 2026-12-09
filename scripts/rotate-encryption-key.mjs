#!/usr/bin/env node
// Re-encrypts every AES-256-GCM secret in the database from OLD to NEW key in ONE transaction, verifying each
// value round-trips before anything is committed. Dry run by default.
//   OLD_KEY=<64 hex> NEW_KEY=<64 hex> node scripts/rotate-encryption-key.mjs [--apply]
// Procedure (see docs/RUNBOOK.md): back up -> run with --apply -> set MONITOR_ENCRYPTION_KEY=<new> in .env.local
// -> redeploy web+worker. Between the commit and the redeploy the running services still hold the old key and
// cannot read secrets, so do both back-to-back during a quiet moment. Keep the old key until you have verified.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const { OLD_KEY, NEW_KEY } = process.env;
const apply = process.argv.includes("--apply");
for (const [n, v] of [["OLD_KEY", OLD_KEY], ["NEW_KEY", NEW_KEY]]) if (!v || !/^[0-9a-f]{64}$/i.test(v)) { console.error(`${n} must be 64 hex chars`); process.exit(2); }
if (OLD_KEY === NEW_KEY) { console.error("OLD_KEY and NEW_KEY are identical"); process.exit(2); }

const dec = (value, key) => { const [iv, tag, data] = value.split(":"); const d = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), Buffer.from(iv, "hex")); d.setAuthTag(Buffer.from(tag, "hex")); return Buffer.concat([d.update(Buffer.from(data, "hex")), d.final()]).toString("utf8"); };
const enc = (plain, key) => { const iv = randomBytes(12); const c = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv); const e = Buffer.concat([c.update(plain, "utf8"), c.final()]); return `${iv.toString("hex")}:${c.getAuthTag().toString("hex")}:${e.toString("hex")}`; };
const reencrypt = (value) => { const plain = dec(value, OLD_KEY); const out = enc(plain, NEW_KEY); if (dec(out, NEW_KEY) !== plain) throw new Error("round-trip verification failed"); return out; };

function config() {
  if (process.env.DATABASE_URL) return { connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === "disable" ? false : undefined };
  let ssl = { rejectUnauthorized: false };
  try { ssl = { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true }; } catch {}
  return { host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, ssl };
}

const SETTINGS_COLUMNS = ["teams_webhook_ciphertext", "smtp_host_ciphertext", "smtp_user_ciphertext", "smtp_password_ciphertext", "smtp_to_ciphertext", "power_automate_url_ciphertext", "escalation_teams_webhook_ciphertext"];
const client = new pg.Client(config());
await client.connect();
let count = 0;
try {
  await client.query("BEGIN");
  const settings = await client.query(`SELECT ${SETTINGS_COLUMNS.join(", ")} FROM notification_settings WHERE id = true FOR UPDATE`);
  if (settings.rows[0]) {
    const sets = []; const vals = [];
    for (const col of SETTINGS_COLUMNS) if (settings.rows[0][col]) { vals.push(reencrypt(settings.rows[0][col])); sets.push(`${col} = $${vals.length}`); count += 1; }
    if (sets.length) await client.query(`UPDATE notification_settings SET ${sets.join(", ")} WHERE id = true`, vals);
  }
  // Extra notification channels (Slack / Teams webhook / PagerDuty / signed webhook): target + optional signing secret.
  const channels = await client.query("SELECT id, target_ciphertext, signing_secret_ciphertext FROM notification_channels FOR UPDATE");
  for (const row of channels.rows) {
    await client.query("UPDATE notification_channels SET target_ciphertext = $2, signing_secret_ciphertext = $3 WHERE id = $1",
      [row.id, reencrypt(row.target_ciphertext), row.signing_secret_ciphertext ? reencrypt(row.signing_secret_ciphertext) : null]);
    count += row.signing_secret_ciphertext ? 2 : 1;
  }
  const checks = await client.query("SELECT id, config FROM checks WHERE config ? 'authPasswordCiphertext' FOR UPDATE");
  for (const row of checks.rows) {
    const next = { ...row.config, authPasswordCiphertext: reencrypt(row.config.authPasswordCiphertext) };
    await client.query("UPDATE checks SET config = $2 WHERE id = $1", [row.id, JSON.stringify(next)]); count += 1;
  }
  if (apply) { await client.query("COMMIT"); console.log(`re-encrypted ${count} secret(s) and committed. Now set MONITOR_ENCRYPTION_KEY to the new key and redeploy.`); }
  else { await client.query("ROLLBACK"); console.log(`dry run OK: ${count} secret(s) would be re-encrypted (all verified). Re-run with --apply.`); }
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  console.error(`FAILED, nothing changed: ${error.message}`); process.exitCode = 1;
} finally { await client.end(); }
