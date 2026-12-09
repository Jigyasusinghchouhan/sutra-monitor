-- Dashboard redesign: servers carry an AWS / On-Prem tag, optional AWS details, the agent's own hostname and last
-- seen IP, and a per-server health-check frequency. Incidents record whether they were auto-resolved.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS environment TEXT NOT NULL DEFAULT 'on_prem' CHECK (environment IN ('aws', 'on_prem'));
ALTER TABLE servers ADD COLUMN IF NOT EXISTS aws_instance_id TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS aws_region TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS last_ip TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS agent_hostname TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS check_interval_sec INTEGER NOT NULL DEFAULT 20 CHECK (check_interval_sec BETWEEN 10 AND 3600);

ALTER TABLE incidents ADD COLUMN IF NOT EXISTS auto_resolved BOOLEAN NOT NULL DEFAULT false;
-- Historic incidents the system closed itself (no human resolver recorded).
UPDATE incidents SET auto_resolved = true WHERE status = 'resolved' AND resolved_by IS NULL AND auto_resolved = false;

-- Best-effort tag for servers that already exist: anything the operators named/tagged AWS.
UPDATE servers SET environment = 'aws' WHERE environment = 'on_prem' AND (display_name ILIKE '%aws%' OR 'aws' = ANY(tags));

CREATE INDEX IF NOT EXISTS incidents_opened_idx ON incidents (opened_at DESC);
