-- Per-check false-alert reduction (all optional; NULL/0 = previous behaviour):
--   retry_interval_sec     while a worker-run check is failing but has not yet reached failure_threshold,
--                          re-probe at this (shorter) interval instead of interval_sec.
--   confirmations          extra immediate re-probes (0-3) that must ALSO fail before a failed result is recorded.
--   flap_cooldown_minutes  per-check override of the global flapping cooldown (NULL = use the global setting).
ALTER TABLE checks
  ADD COLUMN IF NOT EXISTS retry_interval_sec integer,
  ADD COLUMN IF NOT EXISTS confirmations smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS flap_cooldown_minutes integer;
ALTER TABLE checks ADD CONSTRAINT checks_retry_interval_sec_range CHECK (retry_interval_sec IS NULL OR retry_interval_sec BETWEEN 5 AND 3600);
ALTER TABLE checks ADD CONSTRAINT checks_confirmations_range CHECK (confirmations BETWEEN 0 AND 3);
ALTER TABLE checks ADD CONSTRAINT checks_flap_cooldown_range CHECK (flap_cooldown_minutes IS NULL OR flap_cooldown_minutes BETWEEN 0 AND 1440);
