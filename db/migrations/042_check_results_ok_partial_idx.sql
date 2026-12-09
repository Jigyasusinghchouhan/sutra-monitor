-- F03 down-since: the "latest ok result" lookup filters status = 'ok' on (check_id, received_at DESC), so for a check
-- that has never recovered it walks every failing row in the 30-day window (statement timeouts on long-failing checks).
-- A partial index holding only ok rows makes that lookup O(1) whether or not an ok row exists.
CREATE INDEX IF NOT EXISTS check_results_ok_check_time_idx ON check_results (check_id, received_at DESC) WHERE status = 'ok';
