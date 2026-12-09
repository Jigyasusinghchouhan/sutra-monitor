import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const admin = { id: "00000000-0000-4000-8000-0000000000aa", email: "a@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000000bb", email: "v@x", role: "viewer", mustChangePassword: false };
const post = (id: string, body: unknown) => new NextRequest(`http://x/api/servers/${id}/commands`, { method: "POST", body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function server(agentVersion: string | null) {
  const r = await pool.query("INSERT INTO servers (hostname, display_name, status, agent_version) VALUES ('h', 'H', 'active', $1) RETURNING id", [agentVersion]);
  return r.rows[0].id as string;
}

describe.skipIf(!hasDb)("systemd actions from the dashboard (real Postgres)", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE agent_commands, servers CASCADE");
    await pool.query(`INSERT INTO admins (id, email, password_hash, role) VALUES ($1, 'a@x', 'x', 'admin') ON CONFLICT DO NOTHING`, [admin.id]);
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });

  it("queues start, stop, reset-failed and daemon-reload for a current agent, and audits them", async () => {
    const { POST } = await import("../../src/app/api/servers/[id]/commands/route");
    const id = await server("0.5.0");
    for (const [commandType, target] of [["start_service", "app.service"], ["stop_service", "app.service"], ["reset_failed_service", "job.service"], ["daemon_reload", "systemd"]]) {
      // each type/target pair is distinct, so none collides with the double-click guard
      const res = await POST(post(id, { commandType, target }), ctx(id));
      expect(res.status, `${commandType}`).toBe(201);
    }
    const rows = (await pool.query("SELECT command_type FROM agent_commands WHERE server_id = $1 ORDER BY requested_at", [id])).rows.map((r) => r.command_type);
    expect(rows).toEqual(["start_service", "stop_service", "reset_failed_service", "daemon_reload"]);
    const audit = await pool.query("SELECT count(*)::int n FROM audit_log WHERE action = 'agent.service_action' AND target_id = $1", [id]);
    expect(audit.rows[0].n).toBe(4);
  });

  it("refuses with 409 when the agent is too old (or unknown), and queues nothing", async () => {
    const { POST } = await import("../../src/app/api/servers/[id]/commands/route");
    for (const v of ["0.4.1", null]) {
      const id = await server(v);
      expect((await POST(post(id, { commandType: "stop_service", target: "app.service" }), ctx(id))).status).toBe(409);
      expect((await POST(post(id, { commandType: "daemon_reload", target: "systemd" }), ctx(id))).status).toBe(409);
    }
    expect((await pool.query("SELECT count(*)::int n FROM agent_commands")).rows[0].n).toBe(0);
  });

  it("old agents can still be restarted (restart needs no new agent)", async () => {
    const { POST } = await import("../../src/app/api/servers/[id]/commands/route");
    const id = await server("0.4.1");
    expect((await POST(post(id, { commandType: "restart_service", target: "app.service" }), ctx(id))).status).toBe(201);
  });

  it("validates targets and never lets the agent control itself", async () => {
    const { POST } = await import("../../src/app/api/servers/[id]/commands/route");
    const id = await server("0.5.0");
    const bad = async (commandType: string, target: string) => (await POST(post(id, { commandType, target }), ctx(id))).status;
    expect(await bad("stop_service", "monitor-agent.service")).toBe(400);
    expect(await bad("start_service", "monitor-agent")).toBe(400);
    expect(await bad("stop_service", "a; rm -rf /")).toBe(400);
    expect(await bad("daemon_reload", "app.service")).toBe(400);   // daemon-reload takes only the fixed target
    expect(await bad("reboot", "systemd")).toBe(400);
    expect(await bad("stop_service", "")).toBe(400);
  });

  it("an identical click within a moment is refused (double-click guard)", async () => {
    const { POST } = await import("../../src/app/api/servers/[id]/commands/route");
    const id = await server("0.5.0");
    expect((await POST(post(id, { commandType: "stop_service", target: "app.service" }), ctx(id))).status).toBe(201);
    expect((await POST(post(id, { commandType: "stop_service", target: "app.service" }), ctx(id))).status).toBe(429);
  });

  it("only admins may send commands", async () => {
    const { POST } = await import("../../src/app/api/servers/[id]/commands/route");
    const id = await server("0.5.0");
    getCurrentAdmin.mockResolvedValue(viewer);
    expect((await POST(post(id, { commandType: "stop_service", target: "app.service" }), ctx(id))).status).toBe(403);
    getCurrentAdmin.mockResolvedValue({ ...viewer, role: "tv" });
    expect((await POST(post(id, { commandType: "daemon_reload", target: "systemd" }), ctx(id))).status).toBe(403);
    getCurrentAdmin.mockResolvedValue(null);
    expect((await POST(post(id, { commandType: "daemon_reload", target: "systemd" }), ctx(id))).status).toBe(401);
  });
});
