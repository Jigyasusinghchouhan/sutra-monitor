import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/auth";

/** A kiosk session lives this long (hours). The wall renews it by signing in again with its stored key. */
export const KIOSK_SESSION_HOURS = 24 * 30;
export const KIOSK_EMAIL_DOMAIN = "kiosk.invalid";
/** httpOnly cookie holding the wall's key so /tv can renew its own session (never readable by page scripts). */
export const KIOSK_COOKIE = "monitor_kiosk";
export const KIOSK_COOKIE_DAYS = 90;

export type KioskKeyRow = { id: string; label: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** Creates a key plus its own read-only account. The plaintext key is returned once and never stored. */
export async function createKioskKey(label: string, createdBy: string): Promise<{ id: string; key: string }> {
  const key = randomBytes(32).toString("base64url");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const email = `tv-${randomBytes(6).toString("hex")}@${KIOSK_EMAIL_DOMAIN}`;
    // The account can never be signed into with a password: it is random and never shown.
    const admin = await client.query(
      `INSERT INTO admins (email, password_hash, role, is_active, must_change_password) VALUES ($1, $2, 'viewer', true, false) RETURNING id`,
      [email, await hashPassword(randomBytes(32).toString("hex"))],
    );
    const row = await client.query(
      `INSERT INTO kiosk_keys (label, key_hash, admin_id, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
      [label, hashKey(key), admin.rows[0].id, createdBy],
    );
    await client.query("COMMIT");
    return { id: row.rows[0].id as string, key };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** The viewer account behind a live (not revoked) key, or null. Records the use. */
export async function adminForKioskKey(key: string): Promise<string | null> {
  if (key.length < 20 || key.length > 200) return null;
  const result = await db.query(
    `UPDATE kiosk_keys k SET last_used_at = now() FROM admins a
      WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND a.id = k.admin_id AND a.is_active RETURNING k.admin_id AS "adminId"`,
    [hashKey(key)],
  );
  return (result.rows[0]?.adminId as string | undefined) ?? null;
}

export async function listKioskKeys(): Promise<KioskKeyRow[]> {
  const r = await db.query(`SELECT id, label, created_at AS "createdAt", last_used_at AS "lastUsedAt", revoked_at AS "revokedAt" FROM kiosk_keys ORDER BY created_at DESC`);
  return r.rows as KioskKeyRow[];
}

/** Revokes a key, deactivates its account and ends its sessions. */
export async function revokeKioskKey(id: string): Promise<boolean> {
  const r = await db.query(`UPDATE kiosk_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING admin_id AS "adminId"`, [id]);
  if (r.rowCount === 0) return false;
  const adminId = r.rows[0].adminId as string;
  await db.query(`UPDATE admins SET is_active = false WHERE id = $1`, [adminId]);
  await db.query(`DELETE FROM admin_sessions WHERE admin_id = $1`, [adminId]);
  return true;
}
