import type { Pool } from "pg";
import { effectiveRetention } from "./retention-config.js";

// Log store upkeep (table created by migration 120): daily partitions are pre-created, whole partitions are
// dropped past the `logsDays` retention. Called from the worker's maintenance loops; failures propagate so
// runMaintenanceTask raises a visible system alert.

/** Keeps daily partitions pre-created 7 days ahead. */
export async function maintainLogPartitions(pool: Pool) {
  const created = await pool.query("SELECT ensure_result_partitions('log_entries'::regclass, CURRENT_DATE - 1, CURRENT_DATE + 7) AS n");
  return { created: created.rows[0].n as number };
}

/** Pure: partition names (`log_entries_pYYYYMMDD`) whose day is strictly before the retention cutoff. */
export function expiredLogPartitions(names: string[], retentionDays: number, now = Date.now()): string[] {
  const cutoff = new Date(now - retentionDays * 86400_000).toISOString().slice(0, 10).replace(/-/g, "");
  return names.filter((n) => /^log_entries_p\d{8}$/.test(n) && n.slice(-8) < cutoff);
}

export async function applyLogRetention(pool: Pool) {
  const stored = await pool.query("SELECT value FROM system_settings WHERE key = 'retention'");
  const days = effectiveRetention(stored.rows[0]?.value).logsDays;
  const parts = await pool.query(
    `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = 'log_entries'`,
  );
  let dropped = 0;
  for (const relname of expiredLogPartitions((parts.rows as Array<{ relname: string }>).map((r) => r.relname), days)) {
    const tx = await pool.connect();
    try {
      await tx.query("BEGIN");
      await tx.query(`ALTER TABLE log_entries DETACH PARTITION ${relname}`);
      await tx.query(`DROP TABLE ${relname}`);
      await tx.query("COMMIT");
    } catch (error) { await tx.query("ROLLBACK").catch(() => undefined); throw error; } finally { tx.release(); }
    dropped += 1;
  }
  const stray = await pool.query(`DELETE FROM ONLY log_entries_default WHERE ts < now() - make_interval(days => $1)`, [days]);
  return { partitionsDropped: dropped, defaultRowsDeleted: stray.rowCount ?? 0, retentionDays: days };
}
