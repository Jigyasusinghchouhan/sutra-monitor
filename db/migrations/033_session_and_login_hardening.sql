-- Phase 9: session idle timeout + per-IP aware login throttling. Additive and idempotent.
ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS admin_sessions_admin_idx ON admin_sessions (admin_id, created_at DESC);

ALTER TABLE login_attempts ADD COLUMN IF NOT EXISTS ip TEXT;
CREATE INDEX IF NOT EXISTS login_attempts_ip_time_idx ON login_attempts (ip, attempted_at DESC);
-- "known good" source addresses per admin: lets a legitimate admin through even while an attacker is
-- hammering their email from elsewhere (the old per-email lockout let anyone lock an admin out).
CREATE INDEX IF NOT EXISTS login_attempts_success_idx ON login_attempts (email, ip, attempted_at DESC) WHERE success = true;
