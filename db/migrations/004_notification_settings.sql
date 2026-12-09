CREATE TABLE IF NOT EXISTS notification_settings (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id = true),
  teams_webhook_ciphertext TEXT,
  smtp_host_ciphertext TEXT,
  smtp_port INTEGER NOT NULL DEFAULT 587,
  smtp_secure BOOLEAN NOT NULL DEFAULT false,
  smtp_user_ciphertext TEXT,
  smtp_password_ciphertext TEXT,
  smtp_from TEXT,
  smtp_to TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES admins(id)
);
