import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { db } from "@/lib/db";

const scrypt = promisify(scryptCallback);
const sessionCookie = "monitor_session";

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const derived = await scrypt(password, salt, 64) as Buffer;
  const expected = Buffer.from(hash, "hex");
  return expected.length === derived.length && timingSafeEqual(expected, derived);
}

export function createSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function hashSession(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// Sessions have BOTH an absolute lifetime (expires_at, set at login) and an idle timeout (last_seen_at).
export const SESSION_ABSOLUTE_HOURS = Number(process.env.MONITOR_SESSION_ABSOLUTE_HOURS ?? 24 * 7);
export const SESSION_IDLE_MINUTES = Number(process.env.MONITOR_SESSION_IDLE_MINUTES ?? 12 * 60);
const MAX_SESSIONS_PER_ADMIN = 10;

export async function getCurrentAdmin() {
  const token = (await cookies()).get(sessionCookie)?.value;
  if (!token) return null;
  const hash = hashSession(token);
  const result = await db.query(
    `SELECT a.id, a.email, a.role, a.must_change_password AS "mustChangePassword",
            (a.role = 'admin' AND COALESCE((SELECT value->>'enforceAdmins' FROM system_settings WHERE key = 'mfa_policy'), 'false') = 'true'
              AND NOT EXISTS (SELECT 1 FROM admin_mfa m WHERE m.admin_id = a.id AND m.enabled_at IS NOT NULL)) AS "mfaEnrollmentRequired",
            (s.last_seen_at < now() - interval '1 minute') AS "touch"
     FROM admin_sessions s JOIN admins a ON a.id = s.admin_id
     WHERE s.session_hash = $1 AND s.expires_at > now() AND s.last_seen_at > now() - make_interval(mins => $2) AND a.is_active = true`,
    [hash, SESSION_IDLE_MINUTES],
  );
  const row = result.rows[0];
  if (!row) return null;
  // Slide the idle window, but write at most once a minute per session (this runs on every API call).
  if (row.touch) void db.query("UPDATE admin_sessions SET last_seen_at = now() WHERE session_hash = $1", [hash]).catch(() => undefined);
  const { touch: _touch, ...admin } = row;
  return admin;
}

/** Creates a session and returns the cookie options. Old sessions beyond the per-admin cap are dropped. */
export async function startSession(adminId: string, hours: number = SESSION_ABSOLUTE_HOURS): Promise<{ token: string; maxAgeSeconds: number }> {
  const token = createSessionToken();
  await db.query("INSERT INTO admin_sessions (admin_id, session_hash, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))", [adminId, hashSession(token), hours]);
  await db.query(
    `DELETE FROM admin_sessions WHERE admin_id = $1 AND id NOT IN (SELECT id FROM admin_sessions WHERE admin_id = $1 ORDER BY created_at DESC LIMIT $2)`,
    [adminId, MAX_SESSIONS_PER_ADMIN],
  );
  return { token, maxAgeSeconds: hours * 3600 };
}

export function sessionCookieOptions(maxAgeSeconds: number) {
  return { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: maxAgeSeconds };
}

const WINDOW = "15 minutes";
const PAIR_LIMIT = 5;        // failures for one (email, IP) pair
const IP_LIMIT = 30;         // failures from one IP across all emails
const EMAIL_LIMIT = 50;      // failures for one email from ALL IPs (distributed guessing)

/**
 * Throttling that an attacker cannot turn into a lockout of the real admin:
 *  - the main limit is per (email, IP): an attacker's failures only block the attacker's own address
 *  - a per-IP ceiling stops one host spraying many emails
 *  - the per-email ceiling (distributed guessing) blocks only addresses that have NEVER logged in
 *    successfully as that admin, so the legitimate admin from a known address still gets in
 */
export async function isLoginRateLimited(email: string, ip: string): Promise<boolean> {
  const result = await db.query(
    `SELECT
       count(*) FILTER (WHERE email = $1 AND ip = $2)::int AS pair,
       count(*) FILTER (WHERE ip = $2)::int AS by_ip,
       count(*) FILTER (WHERE email = $1)::int AS by_email,
       EXISTS (SELECT 1 FROM login_attempts k WHERE k.email = $1 AND k.ip = $2 AND k.success = true AND k.attempted_at > now() - interval '30 days') AS known_ip
     FROM login_attempts
     WHERE success = false AND attempted_at > now() - $3::interval AND (email = $1 OR ip = $2)`,
    [email, ip, WINDOW],
  );
  const row = result.rows[0] ?? { pair: 0, by_ip: 0, by_email: 0, known_ip: false };
  if (row.pair >= PAIR_LIMIT || row.by_ip >= IP_LIMIT) return true;
  if (row.by_email >= EMAIL_LIMIT && !row.known_ip) return true;
  return false;
}

export async function recordLoginAttempt(email: string, success: boolean, ip: string) {
  await db.query(`INSERT INTO login_attempts (email, success, ip) VALUES ($1, $2, $3)`, [email, success, ip]);
  if (success) {
    // A success clears this address's own failures only; it must not wipe an attacker's trail from other IPs.
    await db.query(`DELETE FROM login_attempts WHERE email = $1 AND ip = $2 AND success = false`, [email, ip]);
  }
}

// A real scrypt hash of a throwaway value, verified against when the email is unknown so response time
// does not reveal which emails are registered.
const DUMMY_HASH = `${"00".repeat(16)}:${"00".repeat(64)}`;
export async function burnPasswordCheck(password: string) {
  await verifyPassword(password, DUMMY_HASH);
}

export { sessionCookie };
