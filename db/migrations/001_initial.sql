CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE admins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE servers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hostname TEXT NOT NULL,
  display_name TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  enrolled_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'stale', 'revoked')),
  last_heartbeat TIMESTAMPTZ,
  last_agent_sequence BIGINT NOT NULL DEFAULT 0,
  agent_version TEXT,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES admins(id)
);

CREATE TABLE agent_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id),
  credential_hash TEXT NOT NULL UNIQUE,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);

CREATE TABLE enrollment_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,
  created_by UUID REFERENCES admins(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  used_by_server UUID REFERENCES servers(id)
);

CREATE TABLE checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  check_type TEXT NOT NULL CHECK (check_type IN ('website', 'systemd_service', 'systemd_timer', 'docker_container')),
  name TEXT NOT NULL,
  server_id UUID REFERENCES servers(id),
  config JSONB NOT NULL,
  interval_sec INTEGER NOT NULL DEFAULT 60 CHECK (interval_sec > 0),
  failure_threshold INTEGER NOT NULL DEFAULT 3 CHECK (failure_threshold > 0),
  recovery_threshold INTEGER NOT NULL DEFAULT 2 CHECK (recovery_threshold > 0),
  severity TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('info', 'warning', 'critical')),
  enabled BOOLEAN NOT NULL DEFAULT true,
  paused_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((check_type = 'website' AND server_id IS NULL) OR (check_type <> 'website' AND server_id IS NOT NULL))
);

CREATE TABLE check_results (
  id BIGSERIAL,
  check_id UUID NOT NULL REFERENCES checks(id),
  status TEXT NOT NULL CHECK (status IN ('ok', 'fail', 'unknown')),
  latency_ms INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  detail JSONB,
  agent_sequence BIGINT,
  agent_timestamp TIMESTAMPTZ,
  source TEXT NOT NULL DEFAULT 'worker' CHECK (source IN ('worker', 'agent')),
  idempotency_key TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, received_at),
  UNIQUE (idempotency_key, received_at)
) PARTITION BY RANGE (received_at);

CREATE TABLE check_results_default PARTITION OF check_results DEFAULT;
CREATE INDEX idx_check_results_check_time ON check_results (check_id, received_at DESC);

CREATE TABLE incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  check_id UUID NOT NULL REFERENCES checks(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_at TIMESTAMPTZ,
  acknowledged_by UUID REFERENCES admins(id),
  resolved_at TIMESTAMPTZ,
  summary TEXT
);
CREATE UNIQUE INDEX incidents_one_active_per_check ON incidents (check_id) WHERE status IN ('open', 'acknowledged');

CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL REFERENCES incidents(id),
  channel TEXT NOT NULL CHECK (channel IN ('teams', 'smtp', 'dashboard')),
  event_type TEXT NOT NULL CHECK (event_type IN ('failure', 'recovery')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_attempt_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  error_detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id BIGSERIAL PRIMARY KEY,
  actor_id UUID REFERENCES admins(id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id UUID,
  request_id TEXT,
  detail JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_servers_status ON servers (status) WHERE revoked_at IS NULL;
CREATE INDEX idx_notifications_due ON notifications (next_attempt_at) WHERE status = 'pending';
CREATE INDEX idx_audit_log_created ON audit_log (created_at DESC);
