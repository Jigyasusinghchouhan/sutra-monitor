-- Per-server monitoring category master switches (services / docker / processes / databases). A category switched OFF
-- disables its checks (remembering which ones the switch disabled so ON restores exactly those) and stops
-- heartbeat auto-provisioning from creating new checks for it.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS monitoring_config JSONB NOT NULL DEFAULT '{"services": true, "docker": true, "processes": true, "databases": true}'::jsonb;
ALTER TABLE checks ADD COLUMN IF NOT EXISTS disabled_by_category BOOLEAN NOT NULL DEFAULT false;
-- Last health the worker saw for the server (healthy | unhealthy | unknown): lets it emit "server.health_changed" once per transition.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS last_health TEXT;
