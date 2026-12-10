-- Custom metrics (2/3): one row per unique (name, tags, source). source is 'ingest' (API push) or 'server:<uuid>' (agent StatsD).
-- Rollback: DROP TABLE custom_metric_series CASCADE;
CREATE TABLE IF NOT EXISTS custom_metric_series (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  tags JSONB NOT NULL DEFAULT '{}'::jsonb,
  tags_key TEXT NOT NULL,
  source TEXT NOT NULL,
  server_id UUID REFERENCES servers(id) ON DELETE CASCADE,
  last_value DOUBLE PRECISION,
  last_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (name, tags_key, source)
);
CREATE INDEX IF NOT EXISTS idx_custom_metric_series_name ON custom_metric_series (name);
CREATE INDEX IF NOT EXISTS idx_custom_metric_series_source ON custom_metric_series (source);
