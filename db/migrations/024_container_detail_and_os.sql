-- Container ID + health status (from `docker inspect`), and host OS (from the agent's
-- os.type()/os.release()) — requested columns for the Docker and Servers pages.
ALTER TABLE server_docker_containers ADD COLUMN IF NOT EXISTS container_id TEXT;
ALTER TABLE server_docker_containers ADD COLUMN IF NOT EXISTS health TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS os TEXT;
