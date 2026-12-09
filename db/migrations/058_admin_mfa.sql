-- TOTP MFA per docs/SECURITY.md. Secrets are AES-256-GCM ciphertext (same helper as other secrets).
-- enabled_at IS NULL = enrollment started but not activated. last_used_step blocks code replay.
-- Rollback: DROP TABLE admin_mfa_pending, admin_recovery_codes, admin_mfa;
CREATE TABLE IF NOT EXISTS admin_mfa (
  admin_id UUID PRIMARY KEY REFERENCES admins(id) ON DELETE CASCADE,
  secret_ciphertext TEXT NOT NULL,
  enabled_at TIMESTAMPTZ,
  last_used_step BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin_recovery_codes (
  id BIGSERIAL PRIMARY KEY,
  admin_id UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  UNIQUE (admin_id, code_hash)
);
-- Short-lived (5 min) "password OK, second factor outstanding" rows. NOT a usable session.
CREATE TABLE IF NOT EXISTS admin_mfa_pending (
  token_hash TEXT PRIMARY KEY,
  admin_id UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_mfa_pending_expiry ON admin_mfa_pending (expires_at);
