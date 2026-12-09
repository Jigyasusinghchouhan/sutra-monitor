-- Short root-cause statement on the incident itself (the long-form RCA stays in incident_reports).
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS root_cause TEXT CHECK (root_cause IS NULL OR char_length(root_cause) <= 2000);
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS root_cause_updated_at TIMESTAMPTZ;
