-- Every check now always alerts as "critical" — info/warning severities are retired.
UPDATE checks SET severity = 'critical' WHERE severity <> 'critical';
UPDATE incidents SET severity = 'critical' WHERE severity <> 'critical';
ALTER TABLE checks ALTER COLUMN severity SET DEFAULT 'critical';
