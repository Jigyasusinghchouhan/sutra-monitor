-- Live CPU%/Mem% (from `docker stats`) and restart count (from `docker inspect`) per container,
-- so a container stuck crash-looping or under resource pressure shows up even while it's "Up".
ALTER TABLE server_docker_containers
  ADD COLUMN IF NOT EXISTS cpu_percent NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS mem_percent NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS restart_count INTEGER;
