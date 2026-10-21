-- Adds Power Automate as a fourth notification channel alongside dashboard/teams/smtp.
ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS power_automate_url_ciphertext TEXT;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_channel_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_channel_check
  CHECK (channel = ANY (ARRAY['teams'::text, 'smtp'::text, 'dashboard'::text, 'power_automate'::text]));
