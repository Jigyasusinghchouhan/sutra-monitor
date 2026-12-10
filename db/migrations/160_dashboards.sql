-- Custom dashboards: a validated, versioned JSON widget grid per dashboard (size-limited in the API).
-- shared = visible read-only to every signed-in user; share_nonce backs the signed read-only link (NULL = no link; rotate to revoke).
-- Rollback: DROP TABLE dashboards;
CREATE TABLE IF NOT EXISTS dashboards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description TEXT NOT NULL DEFAULT '',
  shared BOOLEAN NOT NULL DEFAULT false,
  share_nonce TEXT,
  definition JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dashboards_owner_idx ON dashboards (owner_id);
