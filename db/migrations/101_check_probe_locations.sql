-- Which probe locations run which check, per-location results, and the per-check quorum.
-- checks.location_quorum: number of reporting locations that must fail before the check counts as DOWN (NULL = majority).
-- probe_results is kept separate from check_results: the worker folds the locations' latest results into ONE
-- quorum verdict that it records in check_results, so incident logic is unchanged.
-- Rollback: DROP TABLE probe_results, check_probe_locations; ALTER TABLE checks DROP COLUMN location_quorum;

ALTER TABLE checks ADD COLUMN IF NOT EXISTS location_quorum INTEGER CHECK (location_quorum IS NULL OR location_quorum BETWEEN 1 AND 20);

CREATE TABLE IF NOT EXISTS check_probe_locations (
  check_id UUID NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES probe_locations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (check_id, location_id)
);
CREATE INDEX IF NOT EXISTS check_probe_locations_location_idx ON check_probe_locations (location_id);

CREATE TABLE IF NOT EXISTS probe_results (
  id BIGSERIAL PRIMARY KEY,
  check_id UUID NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES probe_locations(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('ok', 'fail', 'unknown')),
  latency_ms INTEGER,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (check_id, location_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS probe_results_latest_idx ON probe_results (check_id, location_id, received_at DESC);
CREATE INDEX IF NOT EXISTS probe_results_received_idx ON probe_results (received_at);
