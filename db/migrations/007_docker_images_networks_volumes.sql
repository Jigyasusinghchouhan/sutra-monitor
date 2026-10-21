-- Real Docker images/networks/volumes inventory, reported by the agent on each heartbeat,
-- replacing the remaining sample data on the Docker sub-pages.
CREATE TABLE IF NOT EXISTS server_docker_images (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  repository TEXT NOT NULL,
  tag TEXT NOT NULL,
  size TEXT,
  created_since TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, repository, tag)
);

CREATE TABLE IF NOT EXISTS server_docker_networks (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  driver TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, name)
);

CREATE TABLE IF NOT EXISTS server_docker_volumes (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  driver TEXT,
  mountpoint TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, name)
);
