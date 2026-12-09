-- Real systemd service/timer inventory, reported by the agent's `systemctl list-units` on each
-- heartbeat — mirrors server_docker_containers (006_docker_containers.sql): the agent already
-- auto-discovers every container with no check required, so services/timers get the same
-- zero-config visibility instead of needing a manually-created check per unit.
CREATE TABLE IF NOT EXISTS server_systemd_units (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  unit_type TEXT NOT NULL CHECK (unit_type IN ('service', 'timer')),
  name TEXT NOT NULL,
  active_state TEXT,
  enabled_state TEXT,
  restart_count INT,
  last_result TEXT,
  crash_looping BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, unit_type, name)
);
