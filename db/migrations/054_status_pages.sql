-- Public status pages: an admin-curated, slug-addressed view over selected checks. Each check appears under an
-- admin-chosen PUBLIC display name (required), so no hostname/IP/internal name is ever derived from the check.
CREATE TABLE IF NOT EXISTS status_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$'),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  description TEXT CHECK (description IS NULL OR char_length(description) <= 500),
  published BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES admins(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS status_page_items (
  page_id UUID NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
  check_id UUID NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, check_id)
);
CREATE INDEX IF NOT EXISTS status_page_items_check_idx ON status_page_items (check_id);
