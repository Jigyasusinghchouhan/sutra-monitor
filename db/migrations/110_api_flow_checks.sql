-- Synthetic multi-step API checks: new check type 'api_flow' (config {steps:[...]}), worker-run (server_id NULL).
-- The existing constraints are widened IN PLACE from their live definitions, so every check type already allowed
-- (including types added by other migrations) is preserved. Idempotent.
-- Rollback: delete checks WHERE check_type = 'api_flow', then re-create checks_check_type_check / checks_check
-- from their definitions without 'api_flow'.
DO $$
DECLARE
  type_def TEXT;
  scope_def TEXT;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO type_def FROM pg_constraint
    WHERE conrelid = 'checks'::regclass AND conname = 'checks_check_type_check';
  IF type_def IS NOT NULL AND type_def NOT LIKE '%''api_flow''%' THEN
    -- "CHECK ((check_type = ANY (ARRAY['a'::text, ...])))" -> append to the array literal.
    type_def := regexp_replace(type_def, '(ARRAY\[.*?)(\]\s*\))', '\1, ''api_flow''::text\2');
    IF type_def NOT LIKE '%''api_flow''%' THEN
      RAISE EXCEPTION 'checks_check_type_check has an unexpected definition; cannot add api_flow: %', type_def;
    END IF;
    ALTER TABLE checks DROP CONSTRAINT checks_check_type_check;
    EXECUTE 'ALTER TABLE checks ADD CONSTRAINT checks_check_type_check ' || type_def;
  END IF;

  SELECT pg_get_constraintdef(oid) INTO scope_def FROM pg_constraint
    WHERE conrelid = 'checks'::regclass AND conname = 'checks_check';
  IF scope_def IS NOT NULL AND scope_def NOT LIKE '%''api_flow''%' THEN
    -- Add api_flow to the worker-run list: the ARRAY[...] that is followed by "AND (server_id IS NULL)".
    scope_def := regexp_replace(scope_def, '\]\)\) AND \(server_id IS NULL\)', ', ''api_flow''::text])) AND (server_id IS NULL)');
    IF scope_def NOT LIKE '%''api_flow''%' THEN
      RAISE EXCEPTION 'checks_check has an unexpected definition; cannot add api_flow: %', scope_def;
    END IF;
    ALTER TABLE checks DROP CONSTRAINT checks_check;
    EXECUTE 'ALTER TABLE checks ADD CONSTRAINT checks_check ' || scope_def;
  END IF;
END $$;
