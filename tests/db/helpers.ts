import { Pool } from "pg";

export const TEST_DB = process.env.TEST_DATABASE_URL;
export const hasDb = Boolean(TEST_DB);
export function makePool() { return new Pool({ connectionString: TEST_DB, max: 10 }); }

export async function reset(pool: Pool) {
  await pool.query(`TRUNCATE notifications, maintenance_suppressions, incidents, check_results, checks, notification_settings, system_alerts, servers CASCADE`);
}

export async function makeCheck(pool: Pool, overrides: Record<string, unknown> = {}) {
  const row: Record<string, any> = { check_type: "website", name: "Test check", severity: "critical", failure_threshold: 2, recovery_threshold: 1, ...overrides };
  const result = await pool.query(
    `INSERT INTO checks (check_type, name, config, severity, failure_threshold, recovery_threshold, server_id)
     VALUES ($1, $2, '{}'::jsonb, $3, $4, $5, $6) RETURNING id, check_type AS "checkType", name, config, server_id AS "serverId", interval_sec AS "intervalSec",
       failure_threshold AS "failureThreshold", recovery_threshold AS "recoveryThreshold", severity`,
    [row.check_type, row.name, row.severity, row.failure_threshold, row.recovery_threshold, row.server_id ?? null],
  );
  return result.rows[0];
}

export async function addResults(pool: Pool, checkId: string, statuses: Array<"ok" | "fail" | "unknown">) {
  for (const [i, status] of statuses.entries()) {
    // oldest first; spaced so ORDER BY received_at DESC is deterministic
    await pool.query(
      `INSERT INTO check_results (check_id, status, source, idempotency_key, received_at) VALUES ($1, $2, 'worker', $3, now() - ($4 * interval '1 second'))`,
      [checkId, status, `t:${checkId}:${i}:${Math.random()}`, (statuses.length - i) * 10],
    );
  }
}
