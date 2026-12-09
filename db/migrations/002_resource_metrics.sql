-- Adds core CPU/RAM/storage resource tracking to servers, for the Sutra Infra Dashboard's
-- NOC-style overview. Reuses the existing servers/agent pipeline rather than a new schema.

ALTER TABLE servers
  ADD COLUMN IF NOT EXISTS cpu_percent NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS mem_percent NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS mem_used_mb INTEGER,
  ADD COLUMN IF NOT EXISTS mem_total_mb INTEGER,
  ADD COLUMN IF NOT EXISTS disk_percent NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS disk_used_gb NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS disk_total_gb NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS resources_updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS server_resource_metrics (
  id BIGSERIAL PRIMARY KEY,
  server_id UUID NOT NULL REFERENCES servers(id),
  cpu_percent NUMERIC(5,2),
  mem_percent NUMERIC(5,2),
  disk_percent NUMERIC(5,2),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_server_resource_metrics_server_time ON server_resource_metrics (server_id, recorded_at DESC);

-- Configurable alert thresholds (never hard-coded in application code).
CREATE TABLE IF NOT EXISTS resource_thresholds (
  metric TEXT PRIMARY KEY CHECK (metric IN ('cpu', 'memory', 'storage')),
  warning_pct NUMERIC(5,2) NOT NULL,
  critical_pct NUMERIC(5,2) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO resource_thresholds (metric, warning_pct, critical_pct) VALUES
  ('cpu', 80, 90),
  ('memory', 80, 90),
  ('storage', 80, 90)
ON CONFLICT (metric) DO NOTHING;
