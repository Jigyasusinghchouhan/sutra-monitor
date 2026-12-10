-- OIDC single sign-on configuration (singleton row). The client secret is AES-256-GCM ciphertext (src/lib/secrets.ts), never returned by the API.
-- Rollback: DROP TABLE sso_config;
CREATE TABLE IF NOT EXISTS sso_config (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT false,
  provider TEXT NOT NULL DEFAULT 'custom' CHECK (provider IN ('google', 'microsoft', 'okta', 'keycloak', 'custom')),
  issuer_url TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_secret_ciphertext TEXT NOT NULL,
  allowed_domains TEXT[] NOT NULL DEFAULT '{}',
  default_role TEXT NOT NULL DEFAULT 'viewer' CHECK (default_role IN ('viewer', 'admin')),
  enforce_sso BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES admins(id) ON DELETE SET NULL
);
