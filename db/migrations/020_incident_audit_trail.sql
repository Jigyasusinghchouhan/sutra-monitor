-- Incident audit trail: who resolved an incident (NULL means the worker auto-resolved it), and a
-- record of deletions instead of a silent hard-delete with no trace.
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES admins(id);

CREATE TABLE incident_deletion_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL,
  check_name TEXT NOT NULL,
  server_name TEXT,
  severity TEXT NOT NULL,
  status_at_deletion TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES admins(id),
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
