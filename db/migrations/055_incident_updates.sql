-- Incident timeline: free-form notes/updates. A note flagged is_public is also shown (body only) on any published
-- status page that includes the incident's check. Non-public notes stay internal.
CREATE TABLE IF NOT EXISTS incident_updates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  is_public BOOLEAN NOT NULL DEFAULT false,
  author_id UUID REFERENCES admins(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS incident_updates_incident_idx ON incident_updates (incident_id, created_at);
