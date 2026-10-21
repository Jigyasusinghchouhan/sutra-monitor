-- Adds the 'tv' role: a wall-display account that can only use the /tv page and its read-only data.
-- Rollback: UPDATE admins SET role = 'viewer' WHERE role = 'tv';  then re-add the old CHECK ((role IN ('admin','viewer'))).
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'admins'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%role%' LOOP
    EXECUTE format('ALTER TABLE admins DROP CONSTRAINT %I', c);
  END LOOP;
  ALTER TABLE admins ADD CONSTRAINT admins_role_check CHECK (role IN ('admin', 'viewer', 'tv'));
END $$;
