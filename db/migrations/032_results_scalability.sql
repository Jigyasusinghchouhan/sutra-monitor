-- Phases 4 & 5: real result de-duplication, a properly partitioned check_results target table,
-- pre-aggregated hourly rollups, and the helper objects the worker uses to maintain partitions.
-- Purely ADDITIVE: nothing existing is altered or dropped, so this is safe to apply live.
-- The switch to the partitioned table is a separate, deliberate step: scripts/partition-check-results.mjs.

-- 1) De-duplication. check_results can only enforce uniqueness with the partition key inside the
--    constraint, which cannot dedupe retries that arrive at different times. A small keyed table can:
--    "have I already stored (check, idempotency key)?" is answered by a PRIMARY KEY, atomically,
--    in the same transaction as the insert. Kept 7 days (retries happen within minutes).
CREATE TABLE IF NOT EXISTS check_result_keys (
  check_id UUID NOT NULL,
  idempotency_key TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (check_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS check_result_keys_age_idx ON check_result_keys (first_seen_at);

-- 2) Target partitioned table (daily RANGE partitions on received_at), same columns as check_results.
CREATE TABLE IF NOT EXISTS check_results_v2 (
  id BIGSERIAL,
  check_id UUID NOT NULL REFERENCES checks(id),
  status TEXT NOT NULL CHECK (status IN ('ok', 'fail', 'unknown')),
  latency_ms INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  detail JSONB,
  agent_sequence BIGINT,
  agent_timestamp TIMESTAMPTZ,
  source TEXT NOT NULL DEFAULT 'worker' CHECK (source IN ('worker', 'agent')),
  idempotency_key TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, received_at)
) PARTITION BY RANGE (received_at);
-- Safety net: a row outside every daily partition must never be rejected (that would be a silent
-- loss of monitoring data). The worker pre-creates partitions ahead of time and alerts if this fills.
CREATE TABLE IF NOT EXISTS check_results_v2_default PARTITION OF check_results_v2 DEFAULT;
CREATE INDEX IF NOT EXISTS check_results_v2_check_time_idx ON check_results_v2 (check_id, received_at DESC);

-- Creates missing daily partitions for [p_from, p_to] on the given partitioned parent. Idempotent.
-- p_prefix names the partitions (<prefix>_pYYYYMMDD); default = the parent's own name. A day already covered by a
-- differently named partition is skipped. If stray rows already sit in the DEFAULT partition for that day, they are
-- moved into the new partition (via a standalone table + ATTACH) instead of aborting the whole call.
CREATE OR REPLACE FUNCTION ensure_result_partitions(parent regclass, p_from date, p_to date, p_prefix text DEFAULT NULL) RETURNS integer AS $$
DECLARE d date; created integer := 0; part_name text; tmp_name text;
        base text := COALESCE(p_prefix, regexp_replace(parent::text, '^.*\.', ''));
        default_part regclass;
BEGIN
  FOR d IN SELECT generate_series(p_from, p_to, interval '1 day')::date LOOP
    part_name := format('%s_p%s', base, to_char(d, 'YYYYMMDD'));
    CONTINUE WHEN to_regclass(part_name) IS NOT NULL;
    BEGIN
      EXECUTE format('CREATE TABLE %I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)', part_name, parent, d::timestamptz, (d + 1)::timestamptz);
      created := created + 1;
    EXCEPTION
      WHEN invalid_object_definition THEN
        NULL; -- the day is already covered by a partition with a different name
      WHEN check_violation THEN
        SELECT c.oid::regclass INTO default_part FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
          WHERE i.inhparent = parent AND pg_get_expr(c.relpartbound, c.oid) = 'DEFAULT';
        tmp_name := part_name || '_tmp';
        EXECUTE format('CREATE TABLE %I (LIKE %s INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', tmp_name, parent);
        EXECUTE format('WITH m AS (DELETE FROM ONLY %s WHERE received_at >= %L AND received_at < %L RETURNING *) INSERT INTO %I SELECT * FROM m', default_part, d::timestamptz, (d + 1)::timestamptz, tmp_name);
        EXECUTE format('ALTER TABLE %I RENAME TO %I', tmp_name, part_name);
        EXECUTE format('ALTER TABLE %s ATTACH PARTITION %I FOR VALUES FROM (%L) TO (%L)', parent, part_name, d::timestamptz, (d + 1)::timestamptz);
        created := created + 1;
    END;
  END LOOP;
  RETURN created;
END $$ LANGUAGE plpgsql;

-- 3) Hourly rollups: uptime/latency questions read these (tiny) instead of scanning raw results,
--    and they outlive raw retention, so long-range uptime survives dropping old raw partitions.
CREATE TABLE IF NOT EXISTS check_result_hourly (
  check_id UUID NOT NULL,
  bucket TIMESTAMPTZ NOT NULL,
  ok_count INTEGER NOT NULL DEFAULT 0,
  fail_count INTEGER NOT NULL DEFAULT 0,
  unknown_count INTEGER NOT NULL DEFAULT 0,
  latency_sum BIGINT NOT NULL DEFAULT 0,
  latency_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (check_id, bucket)
);
CREATE INDEX IF NOT EXISTS check_result_hourly_bucket_idx ON check_result_hourly (bucket);

-- Small key/value state for background maintenance (rollup watermark, partitioning cutover flag, ...).
CREATE TABLE IF NOT EXISTS maintenance_state (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
