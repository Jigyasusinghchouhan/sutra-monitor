-- Lets /api/health and /api/ready report real worker liveliness instead of just "the DB is up".
CREATE TABLE IF NOT EXISTS worker_health (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id = true),
  pid INTEGER,
  started_at TIMESTAMPTZ,
  last_cycle_at TIMESTAMPTZ,
  last_cycle_error TEXT,
  last_external_sync_at TIMESTAMPTZ,
  last_external_sync_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
