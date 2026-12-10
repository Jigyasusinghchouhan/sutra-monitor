-- On-call overrides (swap / vacation cover): between starts_at and ends_at the named person is on call instead of the rotation.
-- When overrides overlap, the most recently created one wins.
-- Rollback: DROP TABLE on_call_overrides;
CREATE TABLE IF NOT EXISTS on_call_overrides (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id UUID NOT NULL REFERENCES on_call_schedules(id) ON DELETE CASCADE,
  admin_id    UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,
  reason      TEXT CHECK (reason IS NULL OR length(reason) <= 200),
  created_by  UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS on_call_overrides_schedule_idx ON on_call_overrides (schedule_id, ends_at);
