-- Maintenance suppression traceability: a suppressed check failure still leaves a trace linking
-- it to the maintenance window that suppressed it, instead of vanishing with no record at all.
-- One row per (window, check) — repeated suppressions while the window stays open update the
-- same row rather than piling up duplicates every worker cycle.
CREATE TABLE maintenance_suppressions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  maintenance_window_id UUID NOT NULL REFERENCES maintenance_windows(id) ON DELETE CASCADE,
  check_id UUID NOT NULL REFERENCES checks(id),
  consecutive_failures INTEGER NOT NULL,
  first_suppressed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_suppressed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_maintenance_suppressions_unique ON maintenance_suppressions (maintenance_window_id, check_id);
