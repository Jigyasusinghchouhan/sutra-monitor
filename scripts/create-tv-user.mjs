// Creates (or resets) a wall-display account: role 'tv', so it can only use the /tv page and its read-only data.
// The password is read from the environment, never from a file or the command line arguments, and is never printed.
// Uses the same DB connection as scripts/migrate.mjs; load env with scripts/lib/load-env.sh, never `source` env files.
//   TV_EMAIL=... TV_PASSWORD=... node scripts/create-tv-user.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, scrypt as scryptCb } from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";

const scrypt = promisify(scryptCb);
const email = (process.env.TV_EMAIL ?? "").trim().toLowerCase();
const password = process.env.TV_PASSWORD ?? "";
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) { console.error("Set TV_EMAIL and TV_PASSWORD (at least 8 characters)."); process.exit(1); }

const ssl = { ca: readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8"), rejectUnauthorized: true };
const pool = new pg.Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, ssl, max: 1 });
try {
  const salt = randomBytes(16).toString("hex");
  const hash = `${salt}:${(await scrypt(password, salt, 64)).toString("hex")}`; // same format as src/lib/auth.ts hashPassword
  const existing = await pool.query("SELECT id, role FROM admins WHERE lower(email) = $1", [email]);
  if (existing.rows[0] && existing.rows[0].role === "admin") { console.error("That email belongs to an admin; refusing to turn it into a TV account."); process.exit(1); }
  const r = existing.rows[0]
    ? await pool.query("UPDATE admins SET password_hash = $2, role = 'tv', is_active = true, must_change_password = false, updated_at = now() WHERE id = $1 RETURNING id", [existing.rows[0].id, hash])
    : await pool.query("INSERT INTO admins (email, password_hash, role, is_active, must_change_password) VALUES ($1, $2, 'tv', true, false) RETURNING id", [email, hash]);
  await pool.query("DELETE FROM admin_sessions WHERE admin_id = $1", [r.rows[0].id]);
  await pool.query("INSERT INTO audit_log (actor_id, action, target_type, target_id, detail) VALUES (NULL, 'admin.create', 'admin', $1, $2::jsonb)", [r.rows[0].id, JSON.stringify({ email, role: "tv", via: "scripts/create-tv-user.mjs" })]);
  console.log(`${existing.rows[0] ? "Updated" : "Created"} TV account ${email} (role tv).`);
} finally { await pool.end(); }
