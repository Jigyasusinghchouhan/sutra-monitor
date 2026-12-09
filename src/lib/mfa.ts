import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { generateSecret, verifyTotp } from "@/lib/totp";

export const MFA_PENDING_COOKIE = "monitor_mfa_pending";
export const MFA_PENDING_MINUTES = 5;
const MAX_PENDING_ATTEMPTS = 5;

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const hashRecoveryCode = (c: string) => createHash("sha256").update(c.replace(/[\s-]/g, "").toUpperCase()).digest("hex");

export function newRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => { const raw = randomBytes(8).toString("hex").slice(0, 10).toUpperCase(); return `${raw.slice(0, 5)}-${raw.slice(5)}`; });
}

export async function getMfaPolicy(): Promise<{ enforceAdmins: boolean }> {
  const r = await db.query("SELECT value FROM system_settings WHERE key = 'mfa_policy'");
  return { enforceAdmins: r.rows[0]?.value?.enforceAdmins === true };
}

export async function mfaStatus(adminId: string) {
  const r = await db.query(
    `SELECT m.enabled_at AS "enabledAt", (SELECT count(*)::int FROM admin_recovery_codes c WHERE c.admin_id = m.admin_id AND c.used_at IS NULL) AS "recoveryLeft"
     FROM admin_mfa m WHERE m.admin_id = $1`, [adminId]);
  const row = r.rows[0];
  return { enrolled: Boolean(row?.enabledAt), pendingEnrollment: Boolean(row) && !row.enabledAt, enabledAt: (row?.enabledAt as string | null) ?? null, recoveryCodesLeft: (row?.recoveryLeft as number | undefined) ?? 0 };
}

export async function hasMfa(adminId: string): Promise<boolean> {
  const r = await db.query("SELECT 1 FROM admin_mfa WHERE admin_id = $1 AND enabled_at IS NOT NULL", [adminId]);
  return r.rowCount === 1;
}

export async function beginEnrollment(adminId: string) {
  const secret = generateSecret();
  await db.query(
    `INSERT INTO admin_mfa (admin_id, secret_ciphertext, enabled_at, last_used_step) VALUES ($1, $2, NULL, 0)
     ON CONFLICT (admin_id) DO UPDATE SET secret_ciphertext = EXCLUDED.secret_ciphertext, last_used_step = 0 WHERE admin_mfa.enabled_at IS NULL`,
    [adminId, encryptSecret(secret)],
  );
  const r = await db.query("SELECT secret_ciphertext, enabled_at FROM admin_mfa WHERE admin_id = $1", [adminId]);
  if (r.rows[0]?.enabled_at) return null; // already enrolled: must disable first
  return decryptSecret(r.rows[0].secret_ciphertext as string)!;
}

/** Activates a pending enrollment if the code is valid; returns fresh recovery codes (shown once) or null. */
export async function activateEnrollment(adminId: string, code: string): Promise<string[] | null> {
  const r = await db.query("SELECT secret_ciphertext, enabled_at, last_used_step FROM admin_mfa WHERE admin_id = $1", [adminId]);
  const row = r.rows[0];
  if (!row || row.enabled_at) return null;
  const step = verifyTotp(decryptSecret(row.secret_ciphertext)!, code, Number(row.last_used_step));
  if (step === null) return null;
  const codes = newRecoveryCodes();
  const tx = await db.connect();
  try {
    await tx.query("BEGIN");
    await tx.query("UPDATE admin_mfa SET enabled_at = now(), last_used_step = $2 WHERE admin_id = $1", [adminId, step]);
    await tx.query("DELETE FROM admin_recovery_codes WHERE admin_id = $1", [adminId]);
    for (const c of codes) await tx.query("INSERT INTO admin_recovery_codes (admin_id, code_hash) VALUES ($1, $2)", [adminId, hashRecoveryCode(c)]);
    await tx.query("COMMIT");
  } catch (e) { await tx.query("ROLLBACK").catch(() => undefined); throw e; } finally { tx.release(); }
  return codes;
}

export async function resetMfa(adminId: string) {
  await db.query("DELETE FROM admin_mfa WHERE admin_id = $1", [adminId]); // recovery codes + pending cascade
  await db.query("DELETE FROM admin_mfa_pending WHERE admin_id = $1", [adminId]);
}

export async function createPending(adminId: string): Promise<{ token: string; maxAgeSeconds: number }> {
  const token = randomBytes(32).toString("base64url");
  await db.query("DELETE FROM admin_mfa_pending WHERE admin_id = $1 OR expires_at < now()", [adminId]);
  await db.query("INSERT INTO admin_mfa_pending (token_hash, admin_id, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))", [hashToken(token), adminId, MFA_PENDING_MINUTES]);
  return { token, maxAgeSeconds: MFA_PENDING_MINUTES * 60 };
}

export type SecondFactorResult = { ok: true; method: "totp" | "recovery" } | { ok: false; reason: "expired" | "invalid" | "locked" };

/** Verifies a TOTP or recovery code against the pending row. Consumes the pending row on success; counts failures and locks after 5. */
export async function completePending(token: string, code: string): Promise<(SecondFactorResult & { adminId?: string })> {
  const p = await db.query("SELECT admin_id, attempts FROM admin_mfa_pending WHERE token_hash = $1 AND expires_at > now()", [hashToken(token)]);
  const pending = p.rows[0];
  if (!pending) return { ok: false, reason: "expired" };
  if (pending.attempts >= MAX_PENDING_ATTEMPTS) { await db.query("DELETE FROM admin_mfa_pending WHERE token_hash = $1", [hashToken(token)]); return { ok: false, reason: "locked" }; }
  const adminId = pending.admin_id as string;
  const clean = code.trim();
  let method: "totp" | "recovery" | null = null;

  if (/^\d{6}$/.test(clean)) {
    const m = await db.query("SELECT secret_ciphertext, last_used_step FROM admin_mfa WHERE admin_id = $1 AND enabled_at IS NOT NULL", [adminId]);
    if (m.rows[0]) {
      const step = verifyTotp(decryptSecret(m.rows[0].secret_ciphertext)!, clean, Number(m.rows[0].last_used_step));
      if (step !== null) {
        // Compare-and-set so two concurrent submissions of the same code cannot both pass.
        const u = await db.query("UPDATE admin_mfa SET last_used_step = $2 WHERE admin_id = $1 AND last_used_step < $2", [adminId, step]);
        if (u.rowCount === 1) method = "totp";
      }
    }
  } else if (clean.length >= 8 && clean.length <= 16) {
    const u = await db.query("UPDATE admin_recovery_codes SET used_at = now() WHERE admin_id = $1 AND code_hash = $2 AND used_at IS NULL", [adminId, hashRecoveryCode(clean)]);
    if (u.rowCount === 1) method = "recovery";
  }

  if (!method) {
    await db.query("UPDATE admin_mfa_pending SET attempts = attempts + 1 WHERE token_hash = $1", [hashToken(token)]);
    return { ok: false, reason: "invalid" };
  }
  await db.query("DELETE FROM admin_mfa_pending WHERE token_hash = $1", [hashToken(token)]);
  return { ok: true, method, adminId };
}
