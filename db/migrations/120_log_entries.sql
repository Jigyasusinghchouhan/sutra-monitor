-- 120: Log management. Time-partitioned (daily) log store with full-text search.
-- Partitions are created ahead and dropped past retention by apps/worker/src/logs-maintenance.ts
-- (retention key logsDays, default 7). Messages are redacted at ingest (src/lib/logs.ts).
-- Rollback: DROP TABLE log_entries CASCADE;
CREATE TABLE IF NOT EXISTS log_entries (
  id          bigint GENERATED ALWAYS AS IDENTITY,
  ts          timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  server_id   uuid REFERENCES servers(id) ON DELETE SET NULL,
  host        text NOT NULL DEFAULT '',
  service     text NOT NULL DEFAULT '',
  level       text NOT NULL DEFAULT 'info' CHECK (level IN ('trace','debug','info','warn','error','fatal')),
  message     text NOT NULL,
  tags        jsonb NOT NULL DEFAULT '{}'::jsonb
) PARTITION BY RANGE (ts);

CREATE TABLE IF NOT EXISTS log_entries_default PARTITION OF log_entries DEFAULT;

-- Indexes on the parent propagate to every (current and future) partition.
CREATE INDEX IF NOT EXISTS log_entries_ts_idx ON log_entries (ts DESC, id DESC);
CREATE INDEX IF NOT EXISTS log_entries_service_ts_idx ON log_entries (service, ts DESC);
CREATE INDEX IF NOT EXISTS log_entries_host_ts_idx ON log_entries (host, ts DESC);
CREATE INDEX IF NOT EXISTS log_entries_fts_idx ON log_entries USING GIN (to_tsvector('simple', message));

SELECT ensure_result_partitions('log_entries'::regclass, CURRENT_DATE - 1, CURRENT_DATE + 7);
