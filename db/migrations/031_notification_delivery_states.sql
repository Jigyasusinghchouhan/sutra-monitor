-- C4: reliable notification delivery.
--   pending   -> never attempted (or manually re-queued)
--   sending   -> claimed by a worker under a lease (lease_until); an expired lease is recovered
--   retrying  -> an attempt failed, next_attempt_at is the backoff time
--   sent      -> really delivered
--   skipped   -> intentionally not sent (skip_reason says why: channel not configured, incident resolved...)
--   exhausted -> max_attempts reached; needs a human (manual retry from the UI)
--   failed    -> legacy value, migrated to exhausted below
-- Idempotent: safe to re-run.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS skip_reason TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 12; -- 15s,30s,60s,2m,4m,8m then 15m steps: ~1.5h of retrying before 'exhausted'

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_status_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_status_check
  CHECK (status IN ('pending', 'sending', 'retrying', 'sent', 'skipped', 'exhausted', 'failed'));

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_event_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_event_type_check
  CHECK (event_type IN ('failure', 'recovery', 'reminder', 'escalation', 'delivery_failure'));

-- Dashboard rows are in-app records, not deliveries: they were stuck 'pending' forever.
UPDATE notifications SET status = 'sent', sent_at = COALESCE(sent_at, created_at) WHERE channel = 'dashboard' AND status = 'pending';
-- Legacy 'failed' rows are historic (mostly "channel not configured" noise from before this change). Keep them as a
-- record but do NOT present them as live delivery problems or invite a manual retry that would send stale alerts.
UPDATE notifications SET status = 'skipped', skip_reason = 'legacy_failure_before_delivery_redesign' WHERE status = 'failed';

CREATE INDEX IF NOT EXISTS notifications_due_idx ON notifications (next_attempt_at) WHERE status IN ('pending', 'retrying');
CREATE INDEX IF NOT EXISTS notifications_lease_idx ON notifications (lease_until) WHERE status = 'sending';
CREATE INDEX IF NOT EXISTS notifications_exhausted_idx ON notifications (created_at DESC) WHERE status = 'exhausted';

-- Operator-visible "this has gone wrong" signal that doesn't depend on any notification channel.
CREATE TABLE IF NOT EXISTS system_alerts (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  detail JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS system_alerts_one_open_per_kind ON system_alerts (kind) WHERE resolved_at IS NULL;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS message TEXT;
