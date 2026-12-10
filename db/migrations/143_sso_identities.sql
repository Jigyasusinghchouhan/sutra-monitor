-- Links a local account to an IdP identity (issuer + immutable `sub`). Email is only used for the FIRST link, never for later logins.
-- Rollback: DROP TABLE sso_identities;
CREATE TABLE IF NOT EXISTS sso_identities (
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  admin_id UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ,
  PRIMARY KEY (issuer, subject)
);
CREATE INDEX IF NOT EXISTS sso_identities_admin_idx ON sso_identities (admin_id);
