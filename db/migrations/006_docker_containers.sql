-- Real Docker container inventory, reported by the agent's `docker ps -a` on each heartbeat.
-- Replaces the Docker page's sample data with what's actually running on enrolled servers.
CREATE TABLE IF NOT EXISTS server_docker_containers (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  image TEXT,
  status TEXT,
  ports TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, name)
);
