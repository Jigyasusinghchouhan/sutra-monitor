-- TV kiosk keys: a long random key that signs a wall display in as a dedicated read-only (viewer) account, so an
-- unattended TV never lands on the login page. Only the SHA-256 of the key is stored; it is shown once on creation.
-- Revoking a key stops new sign-ins; each key owns one generated viewer account whose sessions die with it.
CREATE TABLE IF NOT EXISTS kiosk_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  key_hash TEXT NOT NULL UNIQUE,
  admin_id UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  created_by UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS kiosk_keys_active_idx ON kiosk_keys (key_hash) WHERE revoked_at IS NULL;
