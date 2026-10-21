import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addResults, hasDb, makeCheck, makePool, reset } from "./helpers";
import type { Check } from "../../apps/worker/src/incidents";
import { evaluateIncident, sweepServerStatuses, syncAgentHeartbeatChecks, agentHeartbeatProbe } from "../../apps/worker/src/incidents";

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });

describe.skipIf(!hasDb)("incident evaluation (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); });

  async function evaluate(check: Check) {
    const client = await pool.connect();
    try { await evaluateIncident(client, check); } finally { client.release(); }
  }

  it("opens no incident below the failure threshold", async () => {
    const check = await makeCheck(pool);
    await addResults(pool, check.id, ["ok", "fail"]);
    await evaluate(check);
    expect((await pool.query("SELECT 1 FROM incidents")).rowCount).toBe(0);
  });

  it("opens exactly one incident + its notifications atomically at the threshold", async () => {
    const check = await makeCheck(pool);
    await addResults(pool, check.id, ["ok", "fail", "fail"]);
    await evaluate(check);
    const incidents = await pool.query("SELECT id, status FROM incidents");
    expect(incidents.rows).toHaveLength(1);
    const notes = await pool.query("SELECT channel, status, event_type FROM notifications ORDER BY channel");
    expect(notes.rows.map((r) => r.channel)).toEqual(["dashboard", "power_automate", "smtp", "teams"]);
    expect(notes.rows.find((r) => r.channel === "dashboard")?.status).toBe("sent");
    expect(notes.rows.find((r) => r.channel === "teams")?.status).toBe("pending");
  });

  it("concurrent evaluators never create duplicate incidents or notifications", async () => {
    const check = await makeCheck(pool);
    await addResults(pool, check.id, ["fail", "fail", "fail"]);
    await Promise.all(Array.from({ length: 8 }, () => evaluate(check)));
    expect((await pool.query("SELECT 1 FROM incidents")).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM notifications")).rowCount).toBe(4);
  });

  it("resolves on recovery with exactly one recovery notification per channel, even if re-evaluated", async () => {
    const check = await makeCheck(pool);
    await addResults(pool, check.id, ["fail", "fail"]);
    await evaluate(check);
    await pool.query("UPDATE notifications SET status = 'sent', sent_at = now() WHERE event_type = 'failure'"); // channels announced the failure
    await addResults(pool, check.id, ["ok"]);
    // results inserted with older timestamps than previous ones; make the ok result newest
    await pool.query("UPDATE check_results SET received_at = now() WHERE status = 'ok'");
    await Promise.all([evaluate(check), evaluate(check), evaluate(check)]);
    expect((await pool.query("SELECT status FROM incidents")).rows[0].status).toBe("resolved");
    const rec = await pool.query("SELECT channel FROM notifications WHERE event_type = 'recovery'");
    expect(rec.rowCount).toBe(4);
  });

  it("a failed transaction leaves no half-written incident", async () => {
    const check = await makeCheck(pool);
    await addResults(pool, check.id, ["fail", "fail"]);
    await pool.query("ALTER TABLE notifications ADD CONSTRAINT tmp_fail CHECK (channel <> 'power_automate')");
    try {
      await expect(evaluate(check)).rejects.toThrow();
      expect((await pool.query("SELECT 1 FROM incidents")).rowCount).toBe(0);
      expect((await pool.query("SELECT 1 FROM notifications")).rowCount).toBe(0);
    } finally {
      await pool.query("ALTER TABLE notifications DROP CONSTRAINT tmp_fail");
    }
  });
});

describe.skipIf(!hasDb)("dead agent detection (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); });

  async function makeServer(status: string, heartbeatAgeSec: number | null) {
    const r = await pool.query(
      `INSERT INTO servers (hostname, display_name, status, enrolled_at, last_heartbeat) VALUES ('h', 'Host-' || substr(gen_random_uuid()::text, 1, 6), $1, now() - interval '1 day',
        CASE WHEN $2::int IS NULL THEN NULL ELSE now() - ($2::int * interval '1 second') END) RETURNING id`,
      [status, heartbeatAgeSec],
    );
    return r.rows[0].id as string;
  }

  it("marks an active server stale when heartbeats stop, and active again on recovery", async () => {
    const id = await makeServer("active", 600);
    const client = await pool.connect();
    try {
      await sweepServerStatuses(client);
      expect((await pool.query("SELECT status FROM servers WHERE id = $1", [id])).rows[0].status).toBe("stale");
      await pool.query("UPDATE servers SET last_heartbeat = now() WHERE id = $1", [id]);
      await sweepServerStatuses(client);
      expect((await pool.query("SELECT status FROM servers WHERE id = $1", [id])).rows[0].status).toBe("active");
    } finally { client.release(); }
  });

  it("creates one heartbeat check per live server (idempotent) and none for pending", async () => {
    await makeServer("active", 5); await makeServer("stale", 900); await makeServer("pending", null);
    const client = await pool.connect();
    try { await syncAgentHeartbeatChecks(client); await syncAgentHeartbeatChecks(client); } finally { client.release(); }
    expect((await pool.query("SELECT 1 FROM checks WHERE check_type = 'agent_heartbeat'")).rowCount).toBe(2);
  });

  it("probe fails on an old heartbeat and passes on a fresh one, regardless of old check results", async () => {
    const dead = await makeServer("active", 600);
    const alive = await makeServer("active", 3);
    const client = await pool.connect();
    try {
      await syncAgentHeartbeatChecks(client);
      const checks = (await pool.query(`SELECT id, server_id AS "serverId" FROM checks WHERE check_type = 'agent_heartbeat'`)).rows;
      const deadCheck = checks.find((c) => c.serverId === dead); const aliveCheck = checks.find((c) => c.serverId === alive);
      expect((await agentHeartbeatProbe(client, deadCheck)).status).toBe("fail");
      expect((await agentHeartbeatProbe(client, aliveCheck)).status).toBe("ok");
    } finally { client.release(); }
  });

  it("a dead agent opens ONE actionable incident and recovery resolves it without a duplicate", async () => {
    const id = await makeServer("active", 600);
    const client = await pool.connect();
    try {
      await syncAgentHeartbeatChecks(client);
      const check = (await pool.query(`SELECT id, check_type AS "checkType", name, config, server_id AS "serverId", interval_sec AS "intervalSec", failure_threshold AS "failureThreshold", recovery_threshold AS "recoveryThreshold", severity FROM checks WHERE check_type = 'agent_heartbeat'`)).rows[0];
      for (let i = 0; i < 3; i++) {
        const r = await agentHeartbeatProbe(client, check);
        await pool.query(`INSERT INTO check_results (check_id, status, source, idempotency_key, received_at) VALUES ($1, $2, 'worker', $3, now() - ($4 * interval '1 second'))`, [check.id, r.status, `k${i}`, 30 - i * 10]);
        await evaluateIncident(client, check);
      }
      const open = await pool.query("SELECT summary FROM incidents WHERE status = 'open'");
      expect(open.rowCount).toBe(1);
      expect(open.rows[0].summary).toMatch(/No heartbeat from .* monitoring agent or the host/);

      await pool.query("UPDATE servers SET last_heartbeat = now() WHERE id = $1", [id]);
      const r = await agentHeartbeatProbe(client, check);
      expect(r.status).toBe("ok");
      await pool.query(`INSERT INTO check_results (check_id, status, source, idempotency_key) VALUES ($1, 'ok', 'worker', 'rec')`, [check.id]);
      await evaluateIncident(client, check); await evaluateIncident(client, check);
      expect((await pool.query("SELECT status FROM incidents")).rows.map((x) => x.status)).toEqual(["resolved"]);
    } finally { client.release(); }
  });

  it("a revoked server's heartbeat check is archived and its incident resolved", async () => {
    const id = await makeServer("active", 600);
    const client = await pool.connect();
    try {
      await syncAgentHeartbeatChecks(client);
      const check = (await pool.query("SELECT id FROM checks WHERE check_type = 'agent_heartbeat'")).rows[0];
      await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 'x')", [check.id]);
      await pool.query("UPDATE servers SET revoked_at = now(), status = 'revoked' WHERE id = $1", [id]);
      await syncAgentHeartbeatChecks(client);
      expect((await pool.query("SELECT status FROM incidents")).rows[0].status).toBe("resolved");
      expect((await pool.query("SELECT archived_at FROM checks WHERE id = $1", [check.id])).rows[0].archived_at).not.toBeNull();
    } finally { client.release(); }
  });
});
