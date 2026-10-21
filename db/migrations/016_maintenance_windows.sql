-- Maintenance mode: suppress incidents/notifications for a server or a single check during
-- planned work, while monitoring data keeps being collected as normal.
CREATE TABLE maintenance_windows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope TEXT NOT NULL CHECK (scope IN ('server', 'check')),
  server_id UUID REFERENCES servers(id),
  check_id UUID REFERENCES checks(id),
  reason TEXT,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_by UUID REFERENCES admins(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (scope = 'server' AND server_id IS NOT NULL AND check_id IS NULL) OR
    (scope = 'check' AND check_id IS NOT NULL AND server_id IS NULL)
  )
);
CREATE INDEX idx_maintenance_windows_active ON maintenance_windows (server_id, check_id)
  WHERE ended_at IS NULL;
