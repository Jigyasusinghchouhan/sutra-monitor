-- F14: per-person alert preferences. Additive and idempotent (safe to re-run).
--
-- alert_subscriptions: one row per user (admins row, any role incl. viewer). The personal Teams / Power Automate
-- webhook is stored AES-256-GCM encrypted exactly like notification_settings.*_ciphertext (src/lib/secrets.ts);
-- teams_webhook_hint is a non-secret masked form ("https://host/…ab12") so the UI can show which URL is saved
-- without ever decrypting it.
CREATE TABLE IF NOT EXISTS alert_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL UNIQUE REFERENCES admins(id) ON DELETE CASCADE,
  personal_email TEXT CHECK (personal_email IS NULL OR (length(personal_email) BETWEEN 3 AND 254 AND personal_email LIKE '_%@_%')),
  teams_webhook_ciphertext TEXT,
  teams_webhook_hint TEXT,
  server_scope TEXT NOT NULL DEFAULT 'all' CHECK (server_scope IN ('all', 'selected')),
  server_ids UUID[] NOT NULL DEFAULT '{}',
  min_severity TEXT NOT NULL DEFAULT 'warning' CHECK (min_severity IN ('info', 'warning', 'critical')),
  event_types TEXT[] NOT NULL DEFAULT ARRAY['failure', 'recovery', 'escalation']::text[]
    CHECK (event_types <@ ARRAY['failure', 'recovery', 'escalation']::text[]),
  -- Quiet hours are a local wall-clock window in `timezone`; start > end means it crosses midnight (22:00 -> 07:00).
  quiet_start TIME,
  quiet_end TIME,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  paused BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT alert_subscriptions_quiet_pair CHECK ((quiet_start IS NULL) = (quiet_end IS NULL))
);

-- Personal deliveries live in the same notifications table and use the same leased state machine
-- (pending -> sending -> sent | retrying | skipped | exhausted). subscriber_id says whose they are.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS subscriber_id UUID REFERENCES admins(id) ON DELETE CASCADE;

-- Channel CHECK (last redefined in 014_power_automate_channel.sql): keep every old value, add the two personal channels.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_channel_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_channel_check
  CHECK (channel IN ('teams', 'smtp', 'dashboard', 'power_automate', 'email_user', 'teams_user'));

-- A personal channel always names its subscriber; a team channel never does.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_subscriber_channel_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_subscriber_channel_check
  CHECK ((channel IN ('email_user', 'teams_user')) = (subscriber_id IS NOT NULL));

-- Idempotency: the global UNIQUE (idempotency_key) from 001_initial.sql still applies; personal keys embed the
-- subscriber id ("email_user:failure:<incident>:<admin>"). On top of that, structurally at most ONE failure and ONE
-- recovery row per incident x personal channel x subscriber, whatever the key text. Escalations are keyed by the
-- source escalation row instead, so they are not part of this index.
CREATE UNIQUE INDEX IF NOT EXISTS notifications_one_per_subscriber
  ON notifications (incident_id, channel, event_type, subscriber_id)
  WHERE subscriber_id IS NOT NULL AND event_type IN ('failure', 'recovery');

-- FK cascade / per-subscriber lookups.
CREATE INDEX IF NOT EXISTS notifications_subscriber_idx ON notifications (subscriber_id) WHERE subscriber_id IS NOT NULL;

-- The worker's fan-out scans recent source rows (dashboard failure/recovery, teams escalation) every cycle.
CREATE INDEX IF NOT EXISTS notifications_f14_fanout_src_idx ON notifications (created_at)
  WHERE channel IN ('dashboard', 'teams') AND event_type IN ('failure', 'recovery', 'escalation');
