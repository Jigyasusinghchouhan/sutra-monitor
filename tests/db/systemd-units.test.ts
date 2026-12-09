import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool, reset } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const admin = { id: "00000000-0000-4000-8000-0000000000aa", email: "a@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000000bb", email: "v@x", role: "viewer", mustChangePassword: false };

async function mkServer(name: string, o: { env?: "aws" | "on_prem"; revoked?: boolean } = {}) {
  const r = await pool.query(
    `INSERT INTO servers (hostname, display_name, status, enrolled_at, environment, revoked_at)
     VALUES ($1, $2, 'active', now(), $3, ${o.revoked ? "now()" : "NULL"}) RETURNING id`,
    [`${name}.internal`, name, o.env ?? "on_prem"]);
  return r.rows[0].id as string;
}
const unit = (serverId: string, name: string, active: string, o: { type?: string; crash?: boolean; lastResult?: string; enabled?: string; restarts?: number } = {}) =>
  pool.query(
    `INSERT INTO server_systemd_units (server_id, unit_type, name, active_state, enabled_state, restart_count, crash_looping, last_result)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [serverId, o.type ?? "service", name, active, o.enabled ?? "enabled", o.restarts ?? 0, o.crash ?? false, o.lastResult ?? null]);

describe.skipIf(!hasDb)("GET /api/systemd/units (real Postgres)", () => {
  beforeEach(async () => {
    await reset(pool);
    await pool.query("TRUNCATE server_systemd_units CASCADE");
    await pool.query("INSERT INTO admins (id, email, password_hash) VALUES ($1, 'a@x', 'x:y') ON CONFLICT DO NOTHING", [admin.id]);
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });

  it("joins every server's units, derives status the way the per-server services endpoint does", async () => {
    const web = await mkServer("web-1", { env: "aws" });
    const db1 = await mkServer("db-1", { env: "on_prem" });
    await unit(web, "nginx.service", "active");
    await unit(web, "app.service", "failed", { restarts: 3 });
    await unit(db1, "backup.timer", "active", { type: "timer", lastResult: "exit-code" });

    const { GET } = await import("../../src/app/api/systemd/units/route");
    const body = await (await GET()).json() as { units: any[] };
    expect(body.units).toHaveLength(3);

    const nginx = body.units.find((u) => u.name === "nginx.service");
    expect(nginx).toMatchObject({ serverId: web, serverName: "web-1", environment: "aws", unitType: "service", activeState: "active", status: "running", enabledState: "enabled" });

    const app = body.units.find((u) => u.name === "app.service");
    expect(app).toMatchObject({ status: "failed", restartCount: 3 });

    const timer = body.units.find((u) => u.name === "backup.timer");
    expect(timer).toMatchObject({ serverId: db1, serverName: "db-1", environment: "on_prem", unitType: "timer", status: "failed", lastResult: "exit-code" });

    // sorted by server display name, then unit type, then name
    expect(body.units.map((u) => u.name)).toEqual(["backup.timer", "app.service", "nginx.service"]);
  });

  it("excludes units of revoked servers", async () => {
    const live = await mkServer("live");
    const gone = await mkServer("gone", { revoked: true });
    await unit(live, "nginx.service", "active");
    await unit(gone, "old.service", "active");

    const { GET } = await import("../../src/app/api/systemd/units/route");
    const body = await (await GET()).json() as { units: any[] };
    expect(body.units.map((u) => u.name)).toEqual(["nginx.service"]);
  });

  it("monitored is true only when an enabled check exists for that unit (config->>'unit', falling back to the check's own name)", async () => {
    const web = await mkServer("web-1");
    await unit(web, "cron.service", "active"); // a stock OS unit nobody monitors
    await unit(web, "app.service", "active");
    await unit(web, "deploy.timer", "active", { type: "timer" });
    await unit(web, "old.service", "active"); // has a check, but it's archived — should NOT count as monitored

    await pool.query(
      `INSERT INTO checks (check_type, name, server_id, config, enabled) VALUES
       ('systemd_service', 'App', $1, '{"unit":"app.service"}', true),
       ('systemd_timer', 'Deploy timer', $1, '{"unit":"deploy.timer"}', false),
       ('systemd_service', 'Old', $1, '{"unit":"old.service"}', true)`,
      [web]);
    // Archive the "old.service" check — it must not count as monitored.
    await pool.query(`UPDATE checks SET archived_at = now() WHERE name = 'Old'`);

    const { GET } = await import("../../src/app/api/systemd/units/route");
    const body = await (await GET()).json() as { units: any[] };
    const byName = Object.fromEntries(body.units.map((u) => [u.name, u]));

    expect(byName["cron.service"]).toMatchObject({ monitored: false, checkId: null });
    expect(byName["app.service"].monitored).toBe(true);
    expect(byName["app.service"].checkId).toBeTruthy();
    // enabled=false: has a check, but it's disabled — not "monitored".
    expect(byName["deploy.timer"]).toMatchObject({ monitored: false });
    expect(byName["old.service"]).toMatchObject({ monitored: false, checkId: null });
  });

  it("RBAC: a viewer (monitoring:read) can list units; an unauthenticated caller gets 401", async () => {
    const id = await mkServer("s");
    await unit(id, "nginx.service", "active");
    const { GET } = await import("../../src/app/api/systemd/units/route");

    getCurrentAdmin.mockResolvedValue(viewer);
    const ok = await GET();
    expect(ok.status).toBe(200);
    expect((await ok.json()).units).toHaveLength(1);

    getCurrentAdmin.mockResolvedValue(null);
    const unauth = await GET();
    expect(unauth.status).toBe(401);
  });
});
