-- Kubernetes monitoring (5/5): synthetic worker-run check types 'k8s_workload' (a Deployment/StatefulSet/DaemonSet) and 'k8s_node',
-- created by the worker only for unhealthy objects. Constraints are widened IN PLACE from their live definitions so every type
-- added by other migrations is preserved. Idempotent.
-- Rollback: UPDATE checks SET archived_at = now() WHERE check_type IN ('k8s_workload','k8s_node'); DELETE them, then re-create
-- checks_check_type_check / checks_check without the two k8s types.
DO $$
DECLARE
  type_def TEXT;
  scope_def TEXT;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO type_def FROM pg_constraint
    WHERE conrelid = 'checks'::regclass AND conname = 'checks_check_type_check';
  IF type_def IS NOT NULL AND type_def NOT LIKE '%''k8s_workload''%' THEN
    type_def := regexp_replace(type_def, '(ARRAY\[.*?)(\]\s*\))', '\1, ''k8s_workload''::text, ''k8s_node''::text\2');
    IF type_def NOT LIKE '%''k8s_workload''%' THEN
      RAISE EXCEPTION 'checks_check_type_check has an unexpected definition; cannot add k8s types: %', type_def;
    END IF;
    ALTER TABLE checks DROP CONSTRAINT checks_check_type_check;
    EXECUTE 'ALTER TABLE checks ADD CONSTRAINT checks_check_type_check ' || type_def;
  END IF;

  SELECT pg_get_constraintdef(oid) INTO scope_def FROM pg_constraint
    WHERE conrelid = 'checks'::regclass AND conname = 'checks_check';
  IF scope_def IS NOT NULL AND scope_def NOT LIKE '%''k8s_workload''%' THEN
    scope_def := regexp_replace(scope_def, '\]\)\) AND \(server_id IS NULL\)', ', ''k8s_workload''::text, ''k8s_node''::text])) AND (server_id IS NULL)');
    IF scope_def NOT LIKE '%''k8s_workload''%' THEN
      RAISE EXCEPTION 'checks_check has an unexpected definition; cannot add k8s types: %', scope_def;
    END IF;
    ALTER TABLE checks DROP CONSTRAINT checks_check;
    EXECUTE 'ALTER TABLE checks ADD CONSTRAINT checks_check ' || scope_def;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_checks_k8s_object ON checks ((config->>'clusterId'), (config->>'kind'), (COALESCE(config->>'namespace', '')), (config->>'name'))
  WHERE check_type IN ('k8s_workload', 'k8s_node') AND archived_at IS NULL;
