-- Multi-location uptime probes: a "probe location" is a remote lightweight worker (apps/probe) that enrolls with a
-- single-use token, receives a bearer credential and runs the checks assigned to it. The central worker keeps a
-- built-in "primary" location that is not stored here.
-- Rollback: DROP TABLE probe_credentials, probe_enrollment_tokens, probe_locations;

CREATE TABLE IF NOT EXISTS probe_locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  region TEXT CHECK (region IS NULL OR length(region) <= 80),
  probe_version TEXT,
  last_seen_at TIMESTAMPTZ,
  created_by UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS probe_locations_name_live_idx ON probe_locations (lower(name)) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS probe_enrollment_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id UUID NOT NULL REFERENCES probe_locations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS probe_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id UUID NOT NULL REFERENCES probe_locations(id) ON DELETE CASCADE,
  credential_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);
