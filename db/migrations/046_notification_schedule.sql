-- Per-server notification schedule ("working hours"): Teams / e-mail / Power Automate notifications for incidents of a server
-- are sent only inside its working hours and discarded (status 'skipped', reason 'outside_working_hours') outside them.
-- Monitoring, incidents, the dashboard and the TV are unaffected. No row, or enabled = false, means unchanged behaviour.
-- days: ISO weekdays the working period STARTS on (1 = Monday … 7 = Sunday). An overnight period (start > end) belongs to the day it starts on.
-- Rollback: DROP TABLE server_notification_schedules;  (rows already skipped stay skipped; nothing else depends on this table)
CREATE TABLE IF NOT EXISTS server_notification_schedules (
  server_id   UUID PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  enabled     BOOLEAN NOT NULL DEFAULT false,
  timezone    TEXT NOT NULL DEFAULT 'Asia/Kolkata' CHECK (length(timezone) BETWEEN 1 AND 64),
  days        SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5}' CHECK (cardinality(days) BETWEEN 1 AND 7 AND days <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
  start_time  TIME NOT NULL DEFAULT '09:00',
  end_time    TIME NOT NULL DEFAULT '18:00',
  created_by  UUID REFERENCES admins(id) ON DELETE SET NULL,
  updated_by  UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT notification_schedule_times_differ CHECK (start_time <> end_time)
);
CREATE INDEX IF NOT EXISTS server_notification_schedules_enabled_idx ON server_notification_schedules (server_id) WHERE enabled;
