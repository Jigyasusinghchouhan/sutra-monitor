-- Structured post-incident report, filled in after an incident closes (manually or auto-resolved).
CREATE TABLE IF NOT EXISTS incident_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL UNIQUE REFERENCES incidents(id) ON DELETE CASCADE,
  incident_name TEXT NOT NULL,
  issue_impact TEXT NOT NULL,
  what_happened TEXT NOT NULL,
  resolved_by TEXT NOT NULL,
  rca TEXT NOT NULL,
  resolution_action TEXT NOT NULL,
  incident_date DATE NOT NULL,
  created_by UUID REFERENCES admins(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
