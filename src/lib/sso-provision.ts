import { db } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { isAllowedEmail } from "@/lib/email-domain";
import { domainAllowed, emailVerifiedState, type IdTokenClaims } from "@/lib/oidc-core";
import type { SsoConfig } from "@/lib/oidc";

export type ProvisionResult = { ok: true; adminId: string; created: boolean; linked: boolean } | { ok: false; reason: string };

/** Unusable password hash: verifyPassword() requires "salt:hash", so this can never match any password. */
export const SSO_ONLY_PASSWORD_HASH = "!sso-only";

/**
 * Maps validated ID-token claims to a local account.
 *  1. Known (issuer, sub) identity -> that account (email changes at the IdP never change who logs in).
 *  2. Existing local account with the same email -> linked ONLY when the IdP says email_verified=true (a missing/false claim could be
 *     an attacker-controlled address, e.g. Entra's unverified `email`; they must have the admin link it by signing in once after an
 *     explicit verified claim, or be created by SSO).
 *  3. Otherwise a new account is created (JIT) with the configured default role, no usable password.
 * Both the allowed-domain list and MONITOR_ALLOWED_EMAIL_DOMAIN apply to every path. Disabled accounts are never signed in.
 */
export async function provisionSsoUser(claims: IdTokenClaims, cfg: SsoConfig): Promise<ProvisionResult> {
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (!email) return { ok: false, reason: "no_email_claim" };
  const verified = emailVerifiedState(claims.email_verified);
  if (verified === "no") return { ok: false, reason: "email_not_verified" };
  if (!isAllowedEmail(email)) return { ok: false, reason: "domain_not_allowed" };
  if (!domainAllowed(email, cfg.allowedDomains)) return { ok: false, reason: "domain_not_allowed" };

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const known = await client.query(
      `SELECT a.id, a.is_active, a.role FROM sso_identities i JOIN admins a ON a.id = i.admin_id WHERE i.issuer = $1 AND i.subject = $2`,
      [cfg.issuerUrl, claims.sub],
    );
    let adminId: string; let created = false; let linked = false;
    if (known.rows[0]) {
      if (!known.rows[0].is_active) { await client.query("ROLLBACK"); return { ok: false, reason: "account_disabled" }; }
      adminId = known.rows[0].id;
      await client.query("UPDATE sso_identities SET last_login_at = now() WHERE issuer = $1 AND subject = $2", [cfg.issuerUrl, claims.sub]);
    } else {
      const existing = await client.query("SELECT id, is_active, role FROM admins WHERE email = $1 FOR UPDATE", [email]);
      const row = existing.rows[0];
      if (row) {
        if (!row.is_active) { await client.query("ROLLBACK"); return { ok: false, reason: "account_disabled" }; }
        if (row.role === "tv") { await client.query("ROLLBACK"); return { ok: false, reason: "account_not_linkable" }; }
        if (verified !== "yes") { await client.query("ROLLBACK"); return { ok: false, reason: "link_needs_verified_email" }; }
        adminId = row.id; linked = true;
      } else {
        const ins = await client.query(
          `INSERT INTO admins (email, password_hash, role, must_change_password) VALUES ($1, $2, $3, false) RETURNING id`,
          [email, SSO_ONLY_PASSWORD_HASH, cfg.defaultRole],
        );
        adminId = ins.rows[0].id; created = true;
      }
      await client.query(`INSERT INTO sso_identities (issuer, subject, admin_id, last_login_at) VALUES ($1, $2, $3, now())`, [cfg.issuerUrl, claims.sub, adminId]);
    }
    await client.query("COMMIT");
    if (created) await logAudit({ actorId: adminId, action: "auth.sso_user_created", targetType: "admin", targetId: adminId, detail: { email, role: cfg.defaultRole, issuer: cfg.issuerUrl } });
    if (linked) await logAudit({ actorId: adminId, action: "auth.sso_linked", targetType: "admin", targetId: adminId, detail: { email, issuer: cfg.issuerUrl } });
    return { ok: true, adminId, created, linked };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
