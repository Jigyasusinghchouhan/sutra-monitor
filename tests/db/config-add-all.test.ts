import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool, reset } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });

describe.skipIf(!hasDb)("monitoring switch ON adds every discovered component (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("TRUNCATE server_systemd_units, server_docker_containers, server_pm2_processes CASCADE"); const admin = await pool.query("INSERT INTO admins (email, password_hash) VALUES ('cfg-all@x.com', 'x:y') ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id"); getCurrentAdmin.mockResolvedValue({ id: admin.rows[0].id, email: "cfg-all@x.com", role: "admin", mustChangePassword: false }); });

  async function seed() {
    const s = (await pool.query("INSERT INTO servers (hostname, display_name, status) VALUES ('h', 'S', 'active') RETURNING id")).rows[0].id as string;
    for (const [type, name] of [["service", "nginx.service"], ["service", "idle.service"], ["service", "postgresql.service"], ["timer", "backup.timer"]]) await pool.query("INSERT INTO server_systemd_units (server_id, unit_type, name, active_state) VALUES ($1, $2, $3, $4)", [s, type, name, name === "idle.service" ? "inactive" : "active"]);
    for (const [name, image] of [["web", "app:1"], ["cache", "redis:7"], ["old", "app:0"]]) await pool.query("INSERT INTO server_docker_containers (server_id, name, image, status) VALUES ($1, $2, $3, $4)", [s, name, image, name === "old" ? "Exited (0)" : "Up 1 hour"]);
    for (const n of ["api", "worker"]) await pool.query("INSERT INTO server_pm2_processes (server_id, owner, name, status) VALUES ($1, 'deploy', $2, 'online')", [s, n]);
    return s;
  }
  const put = async (id: string, body: unknown) => {
    const { PUT } = await import("../../src/app/api/servers/[id]/configuration/route");
    return PUT(new NextRequest("http://x", { method: "PUT", headers: { "content-type": "application/json", origin: "http://x" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  };
  const names = async (id: string, type: string) => (await pool.query("SELECT config FROM checks WHERE server_id = $1 AND check_type = $2 AND enabled AND archived_at IS NULL", [id, type])).rows.map((r) => r.config.unit ?? r.config.container ?? `${r.config.owner}/${r.config.name}`).sort();

  it("services ON creates checks for ALL services and timers (including inactive), databases stay a separate switch", async () => {
    const id = await seed();
    expect((await put(id, { monitoring: { services: true } })).status).toBe(200);
    expect(await names(id, "systemd_service")).toEqual(["idle.service", "nginx.service"]);   // postgresql.service belongs to Databases
    expect(await names(id, "systemd_timer")).toEqual(["backup.timer"]);
    expect(await names(id, "docker_container")).toEqual([]);
  });

  it("docker, processes and databases ON add all of their kind; OFF then ON restores everything, even items turned off one by one", async () => {
    const id = await seed();
    await put(id, { monitoring: { docker: true, processes: true, databases: true } });
    expect(await names(id, "docker_container")).toEqual(["cache", "old", "web"]);        // cache is redis -> Databases, still a docker container
    expect(await names(id, "pm2_process")).toEqual(["deploy/api", "deploy/worker"]);
    expect(await names(id, "systemd_service")).toEqual(["postgresql.service"]);
    await put(id, { components: [{ kind: "container", name: "web", monitor: false }] });
    expect(await names(id, "docker_container")).toEqual(["cache", "old"]);
    await put(id, { monitoring: { docker: false } });
    expect(await names(id, "docker_container")).toEqual(["cache"]);                      // cache is governed by the databases switch
    await put(id, { monitoring: { docker: true } });
    expect(await names(id, "docker_container")).toEqual(["cache", "old", "web"]);        // ON = everything again
  });

  it("is idempotent: switching ON twice does not duplicate checks", async () => {
    const id = await seed();
    await put(id, { monitoring: { processes: true } }); await put(id, { monitoring: { processes: true } });
    expect((await pool.query("SELECT count(*)::int n FROM checks WHERE server_id = $1 AND check_type = 'pm2_process'", [id])).rows[0].n).toBe(2);
  });
});
