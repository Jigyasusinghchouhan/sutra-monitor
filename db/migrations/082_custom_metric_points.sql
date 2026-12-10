-- Custom metrics (3/3): raw points. Queries bucket with floor(epoch/step), so the (series_id, ts) index serves every range.
-- Retention: the worker (custom-metrics-maintenance.ts) deletes points older than METRICS_RETENTION_DAYS (default 14).
-- Rollback: DROP TABLE custom_metric_points;
CREATE TABLE IF NOT EXISTS custom_metric_points (
  series_id BIGINT NOT NULL REFERENCES custom_metric_series(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL,
  value DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_custom_metric_points_series_ts ON custom_metric_points (series_id, ts);
CREATE INDEX IF NOT EXISTS idx_custom_metric_points_ts ON custom_metric_points (ts);
