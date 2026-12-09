import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const pool = hasDb ? makePool() : (null as never);
let hashSecret: (s: string) => string;
let routes: Record<string, (r: NextRequest) => Promise<Response>>;

beforeAll(async () => {
  if (!hasDb) return;
  ({ hashSecret } = await import("../../src/lib/agent-crypto"));
  routes = {
    results: (await import("../../src/app/api/agent/results/route")).POST,
    heartbeat: (await import("../../src/app/api/agent/heartbeat/route")).POST,
    rotate: (await import("../../src/app/api/agent/rotate/route")).POST,
    checks: (await import("../../src/app/api/agent/checks/route")).GET as never,
    commands: (await import("../../src/app/api/agent/commands/route")).GET as never,
    logs: (await import("../../src/app/api/agent/logs/route")).GET as never,
  };
});
afterAll(async () => { await pool?.end(); });

const req = (path: string, credential: string, method = "POST", body: unknown = {}) =>
  new NextRequest(`http://x${path}`, { method, headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: JSON.stringify(body) }) });
async function server(credential = "cred", expires: string | null = null) {
  const s = await pool.query("INSERT INTO servers (hostname, display_name, status, enrolled_at) VALUES ('h','H','active', now()) RETURNING id");
  await pool.query(`INSERT INTO agent_credentials (server_id, credential_hash, expires_at) VALUES ($1, $2, ${expires ? `now() + interval '${expires}'` : "NULL"})`, [s.rows[0].id, hashSecret(credential)]);
  return s.rows[0].id as string;
}

describe.skipIf(!hasDb)("agent credential lifecycle (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("TRUNCATE agent_credentials CASCADE"); });

  it("a revoked server's agent is cut off from EVERY agent endpoint, not just heartbeats", async () => {
    const id = await server();
    const check = await makeCheck(pool, { check_type: "systemd_service", server_id: id });
    await pool.query("UPDATE servers SET status = 'revoked', revoked_at = now() WHERE id = $1", [id]);
    const statuses = await Promise.all([
      routes.results(req("/api/agent/results", "cred", "POST", { sequence: 1, results: [{ checkId: check.id, status: "ok" }] })),
      routes.heartbeat(req("/api/agent/heartbeat", "cred", "POST", { sequence: 1 })),
      routes.checks(req("/api/agent/checks", "cred", "GET")),
      routes.commands(req("/api/agent/commands", "cred", "GET")),
      routes.logs(req("/api/agent/logs", "cred", "GET")),
      routes.rotate(req("/api/agent/rotate", "cred")),
    ]);
    expect(statuses.map((r) => r.status)).toEqual([401, 401, 401, 401, 401, 401]);
  });

  it("expired credentials are rejected", async () => {
    await server("old", "-1 minute");
    expect((await routes.checks(req("/api/agent/checks", "old", "GET"))).status).toBe(401);
  });

  it("rotation issues a new expiring credential; old one keeps working for a grace period, then not", async () => {
    const id = await server("c1"); // no expiry yet => due for rotation
    const res = await routes.rotate(req("/api/agent/rotate", "c1"));
    expect(res.status).toBe(200);
    const { credential, expiresAt } = await res.json();
    expect(credential).toBeTruthy(); expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now() + 100 * 86400_000);
    expect((await routes.checks(req("/api/agent/checks", credential, "GET"))).status).toBe(200);
    expect((await routes.checks(req("/api/agent/checks", "c1", "GET"))).status).toBe(200); // within the 24h grace
    await pool.query("UPDATE agent_credentials SET expires_at = now() - interval '1 second' WHERE credential_hash = $1", [hashSecret("c1")]);
    expect((await routes.checks(req("/api/agent/checks", "c1", "GET"))).status).toBe(401);
    expect(id).toBeTruthy();
  });

  it("a fresh credential is not rotated again until it nears expiry", async () => {
    await server("fresh", "170 days");
    expect((await routes.rotate(req("/api/agent/rotate", "fresh"))).status).toBe(409);
    await server("soon", "10 days");
    expect((await routes.rotate(req("/api/agent/rotate", "soon"))).status).toBe(200);
  });

  it("heartbeat reports the credential expiry so the agent knows when to rotate", async () => {
    await server("hb", "50 days");
    const res = await routes.heartbeat(req("/api/agent/heartbeat", "hb", "POST", { sequence: 10, collectors: { systemd: false, docker: false } }));
    expect(res.status).toBe(200);
    expect((await res.json()).credentialExpiresAt).toBeTruthy();
  });
});
