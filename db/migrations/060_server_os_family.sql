-- Which OS family a monitored server runs, chosen when the server is added. Drives the install instructions shown
-- with the enrollment token. Nullable so servers created before this migration keep working (UI falls back to a picker).
-- Rollback: ALTER TABLE servers DROP COLUMN os_family;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS os_family text;
DO $$ BEGIN
  ALTER TABLE servers ADD CONSTRAINT servers_os_family_check CHECK (os_family IS NULL OR os_family IN ('linux', 'windows', 'macos', 'docker'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
