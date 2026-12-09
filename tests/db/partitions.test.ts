import { afterAll, describe, expect, it } from "vitest";
import { hasDb, makePool } from "./helpers";
import { applyRetention, maintainPartitions } from "../../apps/worker/src/maintenance";

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });

// Runs only once the database has been cut over (scripts/partition-check-results.mjs); skipped otherwise.
async function partitioned() {
  if (!hasDb) return false;
  const r = await pool.query("SELECT value FROM maintenance_state WHERE name = 'check_results_partitioned'");
  return r.rows[0]?.value === "true";
}

describe.skipIf(!hasDb)("check_results partition maintenance", () => {
  it("pre-creates upcoming daily partitions, idempotently, and keeps DEFAULT empty", async () => {
    if (!(await partitioned())) return;
    await maintainPartitions(pool);
    const again = await maintainPartitions(pool) as { created: number; strayRows: number };
    expect(again.created).toBe(0); expect(again.strayRows).toBe(0);
    const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10).replace(/-/g, "");
    const r = await pool.query("SELECT count(*)::int n FROM pg_class WHERE relname ~ $1", [`_p${tomorrow}$`]);
    expect(r.rows[0].n).toBeGreaterThan(0);
  });
  it("retention drops whole partitions older than the window", async () => {
    if (!(await partitioned())) return;
    const old = new Date(Date.now() - 100 * 86400_000);
    await pool.query("SELECT ensure_result_partitions('check_results'::regclass, $1::date, $1::date)", [old.toISOString().slice(0, 10)]);
    const out = await applyRetention(pool);
    expect(out.partitionsDropped).toBeGreaterThanOrEqual(1);
    const left = await pool.query("SELECT count(*)::int n FROM pg_class WHERE relname ~ $1", [`_p${old.toISOString().slice(0, 10).replace(/-/g, "")}$`]);
    expect(left.rows[0].n).toBe(0);
  });
});
