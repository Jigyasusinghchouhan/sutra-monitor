-- Custom metrics (1/3): bearer tokens for the ingest endpoint (scope 'ingest') and the Prometheus scrape endpoint (scope 'scrape').
-- Only the SHA-256 of a token is stored; the plaintext is shown once at creation.
-- Rollback: DROP TABLE metric_tokens;
CREATE TABLE IF NOT EXISTS metric_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('ingest', 'scrape')),
  token_hash TEXT NOT NULL UNIQUE,
  created_by UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
