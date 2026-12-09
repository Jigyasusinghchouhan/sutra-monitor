-- Optional reminder notifications for incidents that stay open a long time — off by default (0).
ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS notification_repeat_minutes INTEGER NOT NULL DEFAULT 0 CHECK (notification_repeat_minutes >= 0);

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_event_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_event_type_check
  CHECK (event_type = ANY (ARRAY['failure'::text, 'recovery'::text, 'reminder'::text]));
