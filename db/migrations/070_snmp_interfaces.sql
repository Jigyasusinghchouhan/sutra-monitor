-- SNMP interface traffic polling: the 'snmp_interfaces' check type (IF-MIB walk over SNMP v2c or v3) and its sample store.
-- Each sample keeps the raw octet counters plus the computed in/out bits per second, so rates can be re-derived and graphed.
-- The check type is added by patching the live constraint definitions (not by re-listing every type), so it composes with
-- check types added by other migrations. A snmp_interfaces check always belongs to a server (the network device).
-- Rollback: DELETE FROM checks WHERE check_type = 'snmp_interfaces'; DROP TABLE network_interface_samples;
--           then remove 'snmp_interfaces' from checks_check_type_check and the "OR (check_type = 'snmp_interfaces' ...)" arm of checks_check.

DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid = 'checks'::regclass AND conname = 'checks_check_type_check';
  IF def IS NOT NULL AND position('snmp_interfaces' IN def) = 0 THEN
    EXECUTE 'ALTER TABLE checks DROP CONSTRAINT checks_check_type_check, ADD CONSTRAINT checks_check_type_check '
      || replace(def, 'ARRAY[', 'ARRAY[''snmp_interfaces''::text, ');
  END IF;

  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid = 'checks'::regclass AND conname = 'checks_check';
  IF def IS NOT NULL AND position('snmp_interfaces' IN def) = 0 THEN
    EXECUTE 'ALTER TABLE checks DROP CONSTRAINT checks_check, ADD CONSTRAINT checks_check '
      || left(def, length(def) - 1) || ' OR (check_type = ''snmp_interfaces'' AND server_id IS NOT NULL))';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS network_interface_samples (
  check_id UUID NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
  if_index INTEGER NOT NULL,
  sampled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  if_name TEXT NOT NULL,
  if_alias TEXT,
  oper_status SMALLINT NOT NULL,          -- IF-MIB ifOperStatus: 1 up, 2 down, 3 testing, 4 unknown, 5 dormant, 6 notPresent, 7 lowerLayerDown
  speed_bps BIGINT,
  in_octets NUMERIC(20, 0),
  out_octets NUMERIC(20, 0),
  counter_bits SMALLINT NOT NULL CHECK (counter_bits IN (32, 64)),
  in_bps DOUBLE PRECISION,                -- NULL on the first sample, after a counter reset, or when a 32-bit counter may have wrapped more than once
  out_bps DOUBLE PRECISION,
  PRIMARY KEY (check_id, if_index, sampled_at)
);
CREATE INDEX IF NOT EXISTS network_interface_samples_check_time_idx ON network_interface_samples (check_id, sampled_at DESC);
