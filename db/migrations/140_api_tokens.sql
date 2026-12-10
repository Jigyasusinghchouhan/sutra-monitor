-- Personal API tokens (Authorization: Bearer sutra_pat_...). Only the SHA-256 of the token is stored; the plaintext is shown once at creation.
-- scope 'read' = monitoring/audit reads, 'write' = read + servers/checks/incidents/maintenance changes (see src/lib/api-tokens.ts).
-- Rollback: DROP TABLE api_tokens;
CREATE TABLE IF NOT EXISTS api_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
  expires_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  last_used_ip TEXT,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_tokens_admin_idx ON api_tokens (admin_id, created_at DESC);
