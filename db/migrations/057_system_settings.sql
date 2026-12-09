-- Generic key/value operational settings (admin-editable), plus who/when. Used for: key escrow acknowledgement
-- (flag + timestamp + who, NEVER the key), retention overrides, the MFA enforcement policy.
-- Absent key = built-in default. Rollback: DROP TABLE system_settings;
CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES admins(id) ON DELETE SET NULL
);
