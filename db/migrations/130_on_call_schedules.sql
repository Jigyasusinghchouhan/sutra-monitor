-- On-call schedules: a rotation (daily or weekly) over an ordered list of people. Shift boundaries are wall-clock times in the
-- schedule's IANA timezone (so a 09:00 handoff stays 09:00 across DST changes). anchor_date is the local date the rotation starts
-- (weekly rotations begin on the first handoff_weekday on or after it; handoff_weekday 0 = Sunday .. 6 = Saturday, ignored for daily).
-- ical_token_hash is the SHA-256 of the secret that guards the public iCal feed (the token itself is shown once, then only rotatable).
-- Rollback: DROP TABLE on_call_participants; DROP TABLE on_call_schedules;
CREATE TABLE IF NOT EXISTS on_call_schedules (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  timezone        TEXT NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  rotation        TEXT NOT NULL CHECK (rotation IN ('daily', 'weekly')),
  handoff_time    TEXT NOT NULL CHECK (handoff_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  handoff_weekday SMALLINT NOT NULL DEFAULT 1 CHECK (handoff_weekday BETWEEN 0 AND 6),
  anchor_date     DATE NOT NULL,
  ical_token_hash TEXT,
  created_by      UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS on_call_schedules_name_idx ON on_call_schedules (lower(name));

CREATE TABLE IF NOT EXISTS on_call_participants (
  schedule_id UUID NOT NULL REFERENCES on_call_schedules(id) ON DELETE CASCADE,
  position    SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 50),
  admin_id    UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  PRIMARY KEY (schedule_id, position),
  UNIQUE (schedule_id, admin_id)
);
