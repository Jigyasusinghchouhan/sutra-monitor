-- Inbound alert webhooks (1/2): new synthetic check type 'external_alert' (one per alert source + dedup key, created by the webhook endpoint;
-- worker-independent, evaluated by the normal incident pipeline from the results the endpoint writes) and the alert_sources table
-- (one row per token-authenticated endpoint; only the token's SHA-256 is stored).
-- The existing constraints are widened IN PLACE from their live definitions (same technique as 110), so every check type already allowed
-- (ping, snmp, api_flow, metric_rule, ... whatever other migrations added) is preserved. Idempotent.
-- Rollback: DELETE FROM check_results / incidents for checks WHERE check_type = 'external_alert', delete those checks, DROP TABLE alert_sources,
-- then re-create checks_check_type_check / checks_check without 'external_alert'.
DO $$
DECLARE
  type_def TEXT;
  scope_def TEXT;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO type_def FROM pg_constraint
    WHERE conrelid = 'checks'::regclass AND conname = 'checks_check_type_check';
  IF type_def IS NOT NULL AND type_def NOT LIKE '%''external_alert''%' THEN
    type_def := regexp_replace(type_def, '(ARRAY\[.*?)(\]\s*\))', '\1, ''external_alert''::text\2');
    IF type_def NOT LIKE '%''external_alert''%' THEN
      RAISE EXCEPTION 'checks_check_type_check has an unexpected definition; cannot add external_alert: %', type_def;
    END IF;
    ALTER TABLE checks DROP CONSTRAINT checks_check_type_check;
    EXECUTE 'ALTER TABLE checks ADD CONSTRAINT checks_check_type_check ' || type_def;
  END IF;

  SELECT pg_get_constraintdef(oid) INTO scope_def FROM pg_constraint
    WHERE conrelid = 'checks'::regclass AND conname = 'checks_check';
  IF scope_def IS NOT NULL AND scope_def NOT LIKE '%''external_alert''%' THEN
    -- external_alert is not tied to a server: add it to the list that must have server_id IS NULL.
    scope_def := regexp_replace(scope_def, '\]\)\) AND \(server_id IS NULL\)', ', ''external_alert''::text])) AND (server_id IS NULL)');
    IF scope_def NOT LIKE '%''external_alert''%' THEN
      RAISE EXCEPTION 'checks_check has an unexpected definition; cannot add external_alert: %', scope_def;
    END IF;
    ALTER TABLE checks DROP CONSTRAINT checks_check;
    EXECUTE 'ALTER TABLE checks ADD CONSTRAINT checks_check ' || scope_def;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS alert_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('alertmanager', 'grafana', 'generic', 'aws_sns')),
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  default_severity TEXT NOT NULL DEFAULT 'warning' CHECK (default_severity IN ('info', 'warning', 'critical')),
  -- aws_sns only: optional topic ARN allowlist (a message from any other topic is rejected)
  sns_topic_arn TEXT,
  last_received_at TIMESTAMPTZ,
  last_error TEXT,
  created_by UUID REFERENCES admins(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One live check per (source, dedup key): repeated firing alerts update the same check, a new firing after a resolve re-opens it.
CREATE UNIQUE INDEX IF NOT EXISTS idx_checks_external_alert ON checks ((config->>'sourceId'), (config->>'dedupKey'))
  WHERE check_type = 'external_alert' AND archived_at IS NULL;
