import http from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb, makePool, reset } from "./helpers";
import { encryptSecret } from "../../src/lib/secrets";
import { evaluateIncident, syncAgentHeartbeatChecks, sweepServerStatuses, agentHeartbeatProbe, type Check } from "../../apps/worker/src/incidents";
import { processNotifications } from "../../apps/worker/src/notifications";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MONITOR_ENCRYPTION_KEY = "b".repeat(64);
process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true";

const pool = hasDb ? makePool() : (null as never);
let heartbeat: (r: NextRequest) => Promise<Response>;
let results: (r: NextRequest) => Promise<Response>;
let hashSecret: (s: string) => string;
let hook: http.Server; let hookUrl: string; let cards: Array<{ path: string; card: any }> = [];

beforeAll(async () => {
  if (!hasDb) return;
  ({ POST: heartbeat } = await import("../../src/app/api/agent/heartbeat/route"));
  ({ POST: results } = await import("../../src/app/api/agent/results/route"));
  ({ hashSecret } = await import("../../src/lib/agent-crypto"));
  hook = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { cards.push({ path: req.url ?? "", card: JSON.parse(b || "{}") }); res.end("ok"); }); });
  await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
  hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}`;
});
afterAll(async () => { hook?.close(); await pool?.end(); });

const call = (fn: (r: NextRequest) => Promise<Response>, path: string, body: unknown) =>
  fn(new NextRequest(`http://x${path}`, { method: "POST", headers: { authorization: "Bearer agent-cred", "content-type": "application/json" }, body: JSON.stringify(body) }));
async function tick(check: Check) {
  const c = await pool.connect();
  try { await evaluateIncident(c, check, 0); await processNotifications(c); } finally { c.release(); }
}
const loadCheck = async (name: string): Promise<Check> => (await pool.query(
  `SELECT id, check_type AS "checkType", name, config, server_id AS "serverId", interval_sec AS "intervalSec", failure_threshold AS "failureThreshold", recovery_threshold AS "recoveryThreshold", severity FROM checks WHERE name = $1`, [name])).rows[0];

describe.skipIf(!hasDb)("end to end: agent -> API -> Postgres -> worker -> incident -> notification -> recovery", () => {
  beforeEach(async () => {
    await reset(pool);
    await pool.query("TRUNCATE agent_credentials, check_result_keys, check_result_hourly, server_docker_containers, server_systemd_units CASCADE");
    cards = [];
  });

  async function enrolledServer() {
    const s = await pool.query("INSERT INTO servers (hostname, display_name, status, enrolled_at) VALUES ('h', 'Prod-1', 'active', now()) RETURNING id");
    await pool.query("INSERT INTO agent_credentials (server_id, credential_hash) VALUES ($1, $2)", [s.rows[0].id, hashSecret("agent-cred")]);
    await pool.query(`INSERT INTO notification_settings (id, teams_webhook_ciphertext) VALUES (true, $1) ON CONFLICT (id) DO UPDATE SET teams_webhook_ciphertext = $1`, [encryptSecret(`${hookUrl}/teams`)]);
    return s.rows[0].id as string;
  }

  it("container goes down then recovers: one incident, one failure alert, one recovery alert, no duplicates", async () => {
    await enrolledServer();
    const hb = (seq: number, status: string) => call(heartbeat, "/api/agent/heartbeat", { sequence: seq, collectors: { systemd: true, docker: true }, docker: [{ name: "api", status, image: "i", restartCount: 0 }], systemd: { services: [], timers: [] } });
    expect((await hb(1, "Up 1 hour")).status).toBe(200);
    const check = await loadCheck("api");
    expect(check).toBeTruthy(); // auto-provisioned

    const send = (seq: number, status: "ok" | "fail", key: string) => call(results, "/api/agent/results", { sequence: seq, results: [{ checkId: check.id, status, idempotencyKey: key, agentTimestamp: new Date().toISOString() }] });
    await send(2, "ok", "k0"); await tick(check);
    expect((await pool.query("SELECT 1 FROM incidents")).rowCount).toBe(0);

    await send(3, "fail", "k1"); await send(3, "fail", "k1"); // retried delivery of the same result
    await tick(check);
    expect((await pool.query("SELECT 1 FROM incidents")).rowCount).toBe(0); // 1 failure < threshold 2
    await send(4, "fail", "k2");
    await tick(check); await tick(check); await tick(check);

    const incidents = await pool.query("SELECT status, severity FROM incidents");
    expect(incidents.rows).toEqual([{ status: "open", severity: "critical" }]);
    const failureCards = cards.filter((c) => c.path === "/teams");
    expect(failureCards).toHaveLength(1); // delivered exactly once despite 3 worker ticks
    expect(JSON.stringify(failureCards[0].card)).toContain("api");
    expect((await pool.query("SELECT status FROM notifications WHERE channel = 'teams'")).rows).toEqual([{ status: "sent" }]);

    await send(5, "ok", "k3"); await tick(check);
    expect((await pool.query("SELECT status FROM incidents")).rows).toEqual([{ status: "open" }]); // recovery threshold is 2: one ok is not enough
    await send(6, "ok", "k4"); await tick(check);
    expect((await pool.query("SELECT status FROM incidents")).rows).toEqual([{ status: "resolved" }]);
    await tick(check);
    expect(cards.filter((c) => c.path === "/teams")).toHaveLength(2); // failure + recovery, nothing more
    expect(JSON.stringify(cards[1].card)).toMatch(/Recovery/);
    expect((await pool.query("SELECT count(*)::int n FROM check_results WHERE check_id = $1", [check.id])).rows[0].n).toBe(5); // k1 stored once
  });

  it("agent dies (no heartbeats): server goes stale, ONE actionable alert; agent returns: recovery without a duplicate incident", async () => {
    const serverId = await enrolledServer();
    await pool.query("UPDATE servers SET last_heartbeat = now() - interval '10 minutes' WHERE id = $1", [serverId]);
    const client = await pool.connect();
    try {
      await syncAgentHeartbeatChecks(client); await sweepServerStatuses(client);
      expect((await pool.query("SELECT status FROM servers WHERE id = $1", [serverId])).rows[0].status).toBe("stale");
      const check = await loadCheck("Agent heartbeat — Prod-1");
      for (let i = 0; i < 3; i++) {
        const r = await agentHeartbeatProbe(client, check);
        await pool.query("INSERT INTO check_results (check_id, status, source, idempotency_key, received_at) VALUES ($1, $2, 'worker', $3, now() - ($4 * interval '1 second'))", [check.id, r.status, `d${i}`, 40 - i * 10]);
        await tick(check);
      }
      expect((await pool.query("SELECT status, summary FROM incidents")).rows).toEqual([expect.objectContaining({ status: "open", summary: expect.stringContaining("No heartbeat from Prod-1") })]);
      expect(cards.filter((c) => c.path === "/teams")).toHaveLength(1);

      await call(heartbeat, "/api/agent/heartbeat", { sequence: Date.now(), collectors: { systemd: true, docker: true }, docker: [], systemd: { services: [], timers: [] } });
      expect((await pool.query("SELECT status FROM servers WHERE id = $1", [serverId])).rows[0].status).toBe("active");
      const r = await agentHeartbeatProbe(client, check);
      expect(r.status).toBe("ok");
      await pool.query("INSERT INTO check_results (check_id, status, source, idempotency_key) VALUES ($1, 'ok', 'worker', 'rec')", [check.id]);
      await tick(check); await tick(check);
      expect((await pool.query("SELECT status FROM incidents")).rows).toEqual([{ status: "resolved" }]);
      expect(cards.filter((c) => c.path === "/teams")).toHaveLength(2);
    } finally { client.release(); }
  });
});
