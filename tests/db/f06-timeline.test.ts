import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool, reset } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const admin = { id: "00000000-0000-4000-8000-0000000000aa", email: "a@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000000bb", email: "v@x", role: "viewer", mustChangePassword: false };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (path: string) => new NextRequest(`http://x${path}`, { method: "GET" });

type Env = { success: boolean; data: any; message: string | null };
async function json(res: Response): Promise<Env> { return (await res.json()) as Env; }

async function mkServer(name: string) {
  const r = await pool.query(
    `INSERT INTO servers (hostname, display_name, status, enrolled_at, last_heartbeat) VALUES ($1, $2, 'active', now(), now()) RETURNING id`,
    [`${name}.internal`, name]);
  return r.rows[0].id as string;
}
async function mkCheck(serverId: string, name: string) {
  const r = await pool.query(
    `INSERT INTO checks (check_type, name, server_id, config, severity) VALUES ('systemd_service', $1, $2, $3, 'critical') RETURNING id`,
    [name, serverId, JSON.stringify({ unit: name })]);
  return r.rows[0].id as string;
}
/** `ago` in seconds, so every row has a distinct, deterministic time. */
const event = (serverId: string, type: string, subject: string | null, detail: string | null, ago: number) =>
  pool.query(`INSERT INTO status_events (type, server_id, subject, detail, at) VALUES ($1, $2, $3, $4, now() - ($5 * interval '1 second'))`, [type, serverId, subject, detail, ago]);
const audit = (action: string, targetType: string, targetId: string, detail: Record<string, unknown>, ago: number) =>
  pool.query(`INSERT INTO audit_log (actor_id, action, target_type, target_id, detail, created_at) VALUES ($1, $2, $3, $4, $5, now() - ($6 * interval '1 second'))`,
    [admin.id, action, targetType, targetId, JSON.stringify(detail), ago]);

describe.skipIf(!hasDb)("F06 server timeline API (real Postgres)", () => {
  beforeEach(async () => {
    await reset(pool);
    await pool.query("TRUNCATE status_events, agent_commands CASCADE");
    await pool.query("INSERT INTO admins (id, email, password_hash) VALUES ($1, 'a@x', 'x:y') ON CONFLICT DO NOTHING", [admin.id]);
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });

  it("merges status_events + incidents + agent_commands + audit_log for this server only, newest first", async () => {
    const id = await mkServer("web-1");
    const other = await mkServer("web-2");
    const checkId = await mkCheck(id, "nginx.service");
    const otherCheck = await mkCheck(other, "nginx.service");

    await event(id, "agent.disconnected", "web-1", "No heartbeat for 700s", 900);
    await event(id, "agent.connected", "web-1", "Heartbeat resumed", 800);
    await event(id, "service.failed", "nginx.service", "inactive (dead)", 700);
    await event(id, "incident.created", "Service down: nginx.service", "inactive (dead)", 700); // read from incidents instead
    await event(id, "server.health_changed", "web-1", "healthy -> unhealthy", 690);              // not part of the timeline
    await event(other, "service.failed", "nginx.service", "other server", 650);
    const inc = await pool.query(
      `INSERT INTO incidents (check_id, status, severity, opened_at, resolved_at, auto_resolved, summary)
       VALUES ($1, 'resolved', 'critical', now() - interval '600 seconds', now() - interval '100 seconds', true, 'Service down') RETURNING id`, [checkId]);
    await pool.query(`INSERT INTO incidents (check_id, status, severity, opened_at, summary) VALUES ($1, 'open', 'critical', now() - interval '50 seconds', 'x')`, [otherCheck]);
    await pool.query(
      `INSERT INTO agent_commands (server_id, command_type, target, status, requested_by, requested_at, completed_at)
       VALUES ($1, 'restart_service', 'nginx.service', 'done', $2, now() - interval '300 seconds', now() - interval '290 seconds')`, [id, admin.id]);
    await audit("agent.restart", "server", id, { commandType: "restart_service", target: "nginx.service" }, 300); // duplicate of the command row: skipped
    await audit("component.monitor_off", "server", id, { kind: "service", unit: "cron.service" }, 200);
    await audit("check.update", "check", checkId, { fieldsChanged: ["intervalSec"] }, 150);
    await audit("check.update", "check", otherCheck, { fieldsChanged: ["intervalSec"] }, 140);

    const { GET } = await import("../../src/app/api/servers/[id]/timeline/route");
    const res = await GET(req(`/api/servers/${id}/timeline`), ctx(id));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data.limit).toBe(50);
    const events = body.data.events as Array<{ id: string; at: string; kind: string; category: string; title: string; detail: string | null; href?: string }>;
    expect(events.map((e) => e.kind)).toEqual([
      "incident.auto_resolved", "config.changed", "monitoring.off", "restart.requested", "incident.opened", "service.failed", "agent.connected", "agent.disconnected",
    ]);
    expect(events[0]).toMatchObject({ category: "recovery", title: "Incident auto-resolved: nginx.service", href: `/incidents/${inc.rows[0].id}` });
    expect(events[1]).toMatchObject({ title: "Check updated: nginx.service", href: `/checks/${checkId}`, detail: "Changed interval sec · by a@x" });
    expect(events[2]).toMatchObject({ category: "action", title: "Monitoring turned off: cron.service" });
    expect(events[3]).toMatchObject({ category: "action", title: "Restart requested: nginx.service", detail: "service · Done · by a@x" });
    expect(events[4]).toMatchObject({ category: "failure", detail: "Critical · Service down" });
    expect(events.every((e) => !Number.isNaN(Date.parse(e.at)))).toBe(true);
    expect(JSON.stringify(events)).not.toContain("other server");
  });

  it("clamps ?limit= to 1..200 and validates the id", async () => {
    const id = await mkServer("web-1");
    for (let i = 0; i < 5; i++) await event(id, "docker.failed", `c${i}`, null, 100 - i);
    const { GET } = await import("../../src/app/api/servers/[id]/timeline/route");

    const two = await json(await GET(req(`/api/servers/${id}/timeline?limit=2`), ctx(id)));
    expect(two.data.limit).toBe(2);
    expect(two.data.events.map((e: any) => e.title)).toEqual(["Container failed: c4", "Container failed: c3"]);
    expect((await json(await GET(req(`/api/servers/${id}/timeline?limit=0`), ctx(id)))).data.limit).toBe(1);
    expect((await json(await GET(req(`/api/servers/${id}/timeline?limit=5000`), ctx(id)))).data.limit).toBe(200);

    const bad = await GET(req("/api/servers/not-a-uuid/timeline"), ctx("not-a-uuid"));
    expect(bad.status).toBe(404);
    expect((await json(bad)).success).toBe(false);
    const missing = "00000000-0000-4000-8000-00000000dead";
    expect((await GET(req(`/api/servers/${missing}/timeline`), ctx(missing))).status).toBe(404);
  });

  it("viewers can read the timeline but get no audit_log rows, actor emails or command output", async () => {
    const id = await mkServer("web-1");
    await pool.query(
      `INSERT INTO agent_commands (server_id, command_type, target, status, requested_by, result_detail) VALUES ($1, 'restart_container', 'web', 'failed', $2, 'boom')`, [id, admin.id]);
    await audit("component.monitor_on", "server", id, { kind: "container", container: "web" }, 10);
    await event(id, "docker.failed", "web", "exited", 20);
    getCurrentAdmin.mockResolvedValue(viewer);
    const { GET } = await import("../../src/app/api/servers/[id]/timeline/route");
    const body = await json(await GET(req(`/api/servers/${id}/timeline`), ctx(id)));
    expect(body.success).toBe(true);
    expect(body.data.events.map((e: any) => e.kind)).toEqual(["restart.requested", "docker.failed"]);
    expect(body.data.events[0].detail).toBe("container · Failed");
    expect(JSON.stringify(body.data)).not.toContain("a@x");
  });

  it("401 envelope when signed out", async () => {
    getCurrentAdmin.mockResolvedValue(null);
    const id = await mkServer("web-1");
    const { GET } = await import("../../src/app/api/servers/[id]/timeline/route");
    const res = await GET(req(`/api/servers/${id}/timeline`), ctx(id));
    expect(res.status).toBe(401);
    expect((await json(res)).success).toBe(false);
  });
});
