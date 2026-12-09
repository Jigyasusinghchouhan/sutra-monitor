-- Cron/heartbeat checks: a job pings /api/heartbeat/<token>; only the SHA-256 of the token is stored.
ALTER TABLE checks
  ADD COLUMN IF NOT EXISTS heartbeat_token_hash text,
  ADD COLUMN IF NOT EXISTS last_ping_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS idx_checks_heartbeat_token ON checks (heartbeat_token_hash) WHERE heartbeat_token_hash IS NOT NULL;
