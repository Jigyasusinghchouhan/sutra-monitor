-- Real-time feed: one row per notable status transition (agent connected/disconnected, service/docker failed/recovered,
-- incident created/resolved, server health change). Read by GET /api/stream (SSE) and GET /api/changes (polling).
CREATE TABLE IF NOT EXISTS status_events (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  type TEXT NOT NULL,
  server_id UUID REFERENCES servers(id) ON DELETE CASCADE,
  subject TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS status_events_at_idx ON status_events (at);
