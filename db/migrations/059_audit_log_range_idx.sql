-- Keyset pagination for the audit-log export (created_at, id) within a date range.
-- Rollback: DROP INDEX idx_audit_log_created_id;
CREATE INDEX IF NOT EXISTS idx_audit_log_created_id ON audit_log (created_at, id);
