-- Outbound ticketing (Jira / GitHub Issues / Linear / ServiceNow): an issue is created when an incident opens and updated + closed when it resolves.
-- credentials_ciphertext is the AES-256-GCM (src/lib/secrets.ts) encryption of a JSON object holding the API credentials; config holds only
-- non-secret mapping (project key, repo, team id, instance URL ...).
-- Rollback: DROP TABLE incident_external_tickets; DROP TABLE ticket_integrations;
CREATE TABLE IF NOT EXISTS ticket_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('jira', 'github', 'linear', 'servicenow')),
  name TEXT NOT NULL UNIQUE,
  enabled BOOLEAN NOT NULL DEFAULT true,
  -- only incidents of at least this severity get a ticket
  min_severity TEXT NOT NULL DEFAULT 'warning' CHECK (min_severity IN ('info', 'warning', 'critical')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  credentials_ciphertext TEXT NOT NULL,
  created_by UUID REFERENCES admins(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS incident_external_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  integration_id UUID NOT NULL REFERENCES ticket_integrations(id) ON DELETE CASCADE,
  -- pending = create not yet done (or being retried), open = ticket exists, closed = ticket closed, failed = gave up after repeated errors
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'closed', 'failed')),
  external_id TEXT,
  external_key TEXT,
  url TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  UNIQUE (incident_id, integration_id)
);
CREATE INDEX IF NOT EXISTS incident_external_tickets_work_idx ON incident_external_tickets (status, next_attempt_at) WHERE status IN ('pending', 'open');
