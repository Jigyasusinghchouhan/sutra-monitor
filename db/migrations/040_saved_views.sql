-- F10: saved table views (search + filters + sort) per user and table. Personal data: every query is scoped to admin_id.
CREATE TABLE IF NOT EXISTS saved_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  table_key TEXT NOT NULL,
  name TEXT NOT NULL,
  state JSONB NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT saved_views_owner_table_name_key UNIQUE (admin_id, table_key, name)
);
-- At most one default view per user and table.
CREATE UNIQUE INDEX IF NOT EXISTS saved_views_one_default_idx ON saved_views (admin_id, table_key) WHERE is_default;
