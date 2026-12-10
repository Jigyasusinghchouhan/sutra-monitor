-- Scheduled SLA / uptime reports: the worker emails an HTML report to the recipients weekly (previous 7 days) or monthly
-- (previous calendar month), via the SMTP settings under Settings > Notifications. "Send now" sets send_now_requested_at and
-- the worker delivers it on its next pass. Rollback: DROP TABLE report_schedules;
CREATE TABLE IF NOT EXISTS report_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  cadence TEXT NOT NULL CHECK (cadence IN ('weekly', 'monthly')),
  recipients TEXT[] NOT NULL CHECK (cardinality(recipients) BETWEEN 1 AND 20),
  enabled BOOLEAN NOT NULL DEFAULT true,
  next_run_at TIMESTAMPTZ NOT NULL,
  send_now_requested_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_status TEXT CHECK (last_status IN ('sent', 'failed')),
  last_error TEXT,
  created_by UUID REFERENCES admins(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS report_schedules_due_idx ON report_schedules (next_run_at) WHERE enabled;
