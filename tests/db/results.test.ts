import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";
import { rollupHourly, applyRetention } from "../../apps/worker/src/maintenance";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const pool = hasDb ? makePool() : (null as never);
let POST: (req: NextRequest) => Promise<Response>;
let hashSecret: (s: string) => string;

beforeAll(async () => {
  if (!hasDb) return;
  ({ POST } = await import("../../src/app/api/agent/results/route"));
  ({ hashSecret } = await import("../../src/lib/agent-crypto"));
});
afterAll(async () => { await pool?.end(); });

async function makeServerWithCredential(name: string) {
  const s = await pool.query("INSERT INTO servers (hostname, display_name, status) VALUES ($1, $1, 'active') RETURNING id", [name]);
  await pool.query("INSERT INTO agent_credentials (server_id, credential_hash) VALUES ($1, $2)", [s.rows[0].id, hashSecret(`cred-${name}`)]);
  const check = await makeCheck(pool, { check_type: "systemd_service", server_id: s.rows[0].id, name: `svc-${name}` });
  return { serverId: s.rows[0].id as string, credential: `cred-${name}`, check };
}
const send = (credential: string, results: unknown[], sequence = 1) =>
  POST(new NextRequest("http://x/api/agent/results", { method: "POST", headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: JSON.stringify({ sequence, results }) }));
const count = async (checkId?: string) => (await pool.query(`SELECT count(*)::int AS n FROM check_results ${checkId ? "WHERE check_id = $1" : ""}`, checkId ? [checkId] : [])).rows[0].n;

describe.skipIf(!hasDb)("agent result ingestion (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("TRUNCATE check_result_keys, check_result_hourly, agent_credentials CASCADE"); });

  it("stores a result once however many times the same batch is retried", async () => {
    const a = await makeServerWithCredential("a");
    const item = { checkId: a.check.id, status: "ok", idempotencyKey: "k1" };
    expect((await (await send(a.credential, [item])).json()).accepted).toHaveLength(1);
    const second = await (await send(a.credential, [item])).json();
    expect(second.accepted).toHaveLength(0); expect(second.skipped).toHaveLength(1);
    expect(await count(a.check.id)).toBe(1);
  });

  it("concurrent identical requests converge on one row", async () => {
    const a = await makeServerWithCredential("a");
    await Promise.all(Array.from({ length: 10 }, () => send(a.credential, [{ checkId: a.check.id, status: "fail", idempotencyKey: "same" }])));
    expect(await count(a.check.id)).toBe(1);
  });

  it("duplicate keys inside one batch are stored once", async () => {
    const a = await makeServerWithCredential("a");
    await send(a.credential, [{ checkId: a.check.id, status: "ok", idempotencyKey: "d" }, { checkId: a.check.id, status: "ok", idempotencyKey: "d" }]);
    expect(await count(a.check.id)).toBe(1);
  });

  it("an agent cannot write another server's check or suppress its results via a colliding key", async () => {
    const a = await makeServerWithCredential("a"); const b = await makeServerWithCredential("b");
    const hijack = await (await send(b.credential, [{ checkId: a.check.id, status: "fail", idempotencyKey: "x" }])).json();
    expect(hijack.accepted).toHaveLength(0);
    expect(await count(a.check.id)).toBe(0);
    await send(b.credential, [{ checkId: b.check.id, status: "ok", idempotencyKey: "x" }]);
    const legit = await (await send(a.credential, [{ checkId: a.check.id, status: "ok", idempotencyKey: "x" }])).json();
    expect(legit.accepted).toHaveLength(1);
  });

  it("one malformed item does not poison the whole batch", async () => {
    const a = await makeServerWithCredential("a");
    const res = await (await send(a.credential, [{ checkId: "not-a-uuid", status: "ok" }, { checkId: a.check.id, status: "bogus" }, { checkId: a.check.id, status: "ok", idempotencyKey: "good" }])).json();
    expect(res.accepted).toHaveLength(1); expect(res.rejected).toBe(2);
  });

  it("rejects unknown credentials and revoked ones", async () => {
    const a = await makeServerWithCredential("a");
    expect((await send("nope", [{ checkId: a.check.id, status: "ok" }])).status).toBe(401);
    await pool.query("UPDATE agent_credentials SET revoked_at = now()");
    expect((await send(a.credential, [{ checkId: a.check.id, status: "ok" }])).status).toBe(401);
  });

  it("orders late (out-of-order) results by their observed time and clamps future timestamps", async () => {
    const a = await makeServerWithCredential("a");
    const now = Date.now();
    await send(a.credential, [{ checkId: a.check.id, status: "ok", idempotencyKey: "new", agentTimestamp: new Date(now).toISOString() }]);
    await send(a.credential, [{ checkId: a.check.id, status: "fail", idempotencyKey: "late", agentTimestamp: new Date(now - 10 * 60_000).toISOString() }]);
    await send(a.credential, [{ checkId: a.check.id, status: "unknown", idempotencyKey: "future", agentTimestamp: new Date(now + 3_600_000).toISOString() }]);
    const rows = await pool.query("SELECT status, received_at FROM check_results WHERE check_id = $1 ORDER BY received_at DESC", [a.check.id]);
    expect(rows.rows.map((r) => r.status).slice(-1)).toEqual(["fail"]); // the late one sorts oldest
    expect(Math.max(...rows.rows.map((r) => new Date(r.received_at).getTime()))).toBeLessThanOrEqual(Date.now() + 1000);
  });
});

describe.skipIf(!hasDb)("rollups and retention (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("DELETE FROM maintenance_state WHERE name = 'rollup_watermark'"); await pool.query("TRUNCATE check_result_keys, check_result_hourly CASCADE"); });

  it("rolls raw results into hourly buckets idempotently and picks up late results", async () => {
    const check = await makeCheck(pool);
    await pool.query(`INSERT INTO check_results (check_id, status, latency_ms, source, received_at)
      SELECT $1, CASE WHEN g <= 3 THEN 'fail' ELSE 'ok' END, 100, 'worker', now() - interval '30 minutes' - g * interval '1 second' FROM generate_series(1, 10) g`, [check.id]);
    await rollupHourly(pool); await rollupHourly(pool);
    const sum = async () => (await pool.query("SELECT sum(ok_count)::int ok, sum(fail_count)::int fail, sum(latency_sum)::int lat, sum(latency_count)::int n FROM check_result_hourly WHERE check_id = $1", [check.id])).rows[0];
    expect(await sum()).toEqual({ ok: 7, fail: 3, lat: 1000, n: 10 });
    await pool.query("INSERT INTO check_results (check_id, status, source, received_at) VALUES ($1, 'fail', 'worker', now() - interval '20 minutes')", [check.id]);
    await rollupHourly(pool);
    expect((await sum()).fail).toBe(4);
  });

  it("retention removes old raw rows, expired sessions/keys but keeps rollups and recent data", async () => {
    const check = await makeCheck(pool);
    await pool.query("INSERT INTO check_results (check_id, status, source, received_at) VALUES ($1, 'ok', 'worker', now() - interval '90 days'), ($1, 'ok', 'worker', now())", [check.id]);
    await pool.query("INSERT INTO check_result_hourly (check_id, bucket, ok_count) VALUES ($1, now() - interval '90 days', 5)", [check.id]);
    await pool.query("INSERT INTO check_result_keys (check_id, idempotency_key, first_seen_at) VALUES ($1, 'old', now() - interval '30 days'), ($1, 'new', now())", [check.id]);
    await applyRetention(pool);
    expect((await pool.query("SELECT count(*)::int n FROM check_results")).rows[0].n).toBe(1);
    expect((await pool.query("SELECT count(*)::int n FROM check_result_hourly")).rows[0].n).toBe(1);
    expect((await pool.query("SELECT idempotency_key FROM check_result_keys")).rows.map((r) => r.idempotency_key)).toEqual(["new"]);
  });
});

describe.skipIf(!hasDb)("audit log is append-only (real Postgres)", () => {
  it("rejects UPDATE, DELETE of recent rows and TRUNCATE; allows purge beyond retention", async () => {
    await pool.query("ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_delete"); await pool.query("DELETE FROM audit_log WHERE action LIKE 't.%'"); await pool.query("ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_delete");
    await pool.query("INSERT INTO audit_log (action, target_type) VALUES ('t.recent', 'x'), ('t.ancient', 'x')");
    await pool.query("ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update"); // set the ancient row's date as the DB owner would never be able to otherwise
    await pool.query("UPDATE audit_log SET created_at = now() - interval '500 days' WHERE action = 't.ancient'");
    await pool.query("ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_update");
    await expect(pool.query("UPDATE audit_log SET action = 'tampered' WHERE action = 't.recent'")).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM audit_log WHERE action = 't.recent'")).rejects.toThrow(/append-only/);
    await expect(pool.query("TRUNCATE audit_log")).rejects.toThrow(/append-only/);
    await pool.query("DELETE FROM audit_log WHERE action = 't.ancient'"); // beyond retention: allowed
    expect((await pool.query("SELECT count(*)::int n FROM audit_log WHERE action LIKE 't.%'")).rows[0].n).toBe(1);
  });
});

describe.skipIf(!hasDb)("oversized failure context never loses the result (real Postgres)", () => {
  it("drops the log excerpt but stores the failing status", async () => {
    await reset(pool); await pool.query("TRUNCATE agent_credentials, check_result_keys CASCADE");
    const a = await makeServerWithCredential("big");
    const huge = Array.from({ length: 25 }, () => "x".repeat(2000));
    const res = await (await send(a.credential, [{ checkId: a.check.id, status: "fail", idempotencyKey: "big1", detail: { state: "failed", recentLogs: huge } }])).json();
    expect(res.accepted).toHaveLength(1);
    const row = (await pool.query("SELECT status, detail FROM check_results WHERE check_id = $1", [a.check.id])).rows[0];
    expect(row.status).toBe("fail"); expect(row.detail.logsTruncated).toBe(true); expect(row.detail.recentLogs).toBeUndefined();
  });
});

describe.skipIf(!hasDb)("idle static services are not reported as failures (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("TRUNCATE check_result_keys, check_result_hourly, agent_credentials, server_systemd_units CASCADE"); });

  async function setup(name: string, unit: { active: string; enabled: string }) {
    const a = await makeServerWithCredential(name);
    await pool.query(`UPDATE checks SET config = '{"unit":"job.service"}'::jsonb WHERE id = $1`, [a.check.id]);
    await pool.query(`INSERT INTO server_systemd_units (server_id, unit_type, name, active_state, enabled_state, updated_at) VALUES ($1, 'service', 'job.service', $2, $3, now())`, [a.serverId, unit.active, unit.enabled]);
    return a;
  }
  const stored = async (checkId: string) => (await pool.query("SELECT status, detail FROM check_results WHERE check_id = $1 ORDER BY id DESC LIMIT 1", [checkId])).rows[0];

  it("a timer-started (static) service that is inactive between runs is stored as ok", async () => {
    const a = await setup("s1", { active: "inactive", enabled: "static" });
    await send(a.credential, [{ checkId: a.check.id, status: "fail", detail: { state: "inactive", restarts: 0 } }]);
    const row = await stored(a.check.id);
    expect(row.status).toBe("ok");
    expect(row.detail).toMatchObject({ idle: true });
  });

  it("an ordinary (enabled) service that is inactive is still a failure", async () => {
    const a = await setup("s2", { active: "inactive", enabled: "enabled" });
    await send(a.credential, [{ checkId: a.check.id, status: "fail", detail: { state: "inactive" } }]);
    expect((await stored(a.check.id)).status).toBe("fail");
  });

  it("a static service that really FAILED is still a failure", async () => {
    const a = await setup("s3", { active: "failed", enabled: "static" });
    await send(a.credential, [{ checkId: a.check.id, status: "fail", detail: { state: "failed" } }]);
    expect((await stored(a.check.id)).status).toBe("fail");
  });
});
