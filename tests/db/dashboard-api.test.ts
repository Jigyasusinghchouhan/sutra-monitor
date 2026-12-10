import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool, reset } from "./helpers";
import { evaluateIncident, sweepServerHealth, sweepServerStatuses, type Check } from "../../apps/worker/src/incidents";
import { applyRetention } from "../../apps/worker/src/maintenance";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const admin = { id: "00000000-0000-4000-8000-0000000000aa", email: "a@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000000bb", email: "v@x", role: "viewer", mustChangePassword: false };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (path: string, init?: { method?: string; body?: unknown }) =>
  new NextRequest(`http://x${path}`, { method: init?.method ?? "GET", headers: { "content-type": "application/json" }, ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });

type Env = { success: boolean; data: any; message: string | null };
async function json(res: Response): Promise<Env> { return (await res.json()) as Env; }

async function mkServer(name: string, o: { env?: "aws" | "on_prem"; status?: string; hbAgeSec?: number | null } = {}) {
  const hb = o.hbAgeSec === undefined ? 5 : o.hbAgeSec;
  const r = await pool.query(
    `INSERT INTO servers (hostname, display_name, status, enrolled_at, environment, last_heartbeat, cpu_percent, mem_percent, disk_percent)
     VALUES ($1, $2, $3, now(), $4, CASE WHEN $5::int IS NULL THEN NULL ELSE now() - ($5 * interval '1 second') END, 12, 85, 95) RETURNING id`,
    [`${name}.internal`, name, o.status ?? "active", o.env ?? "on_prem", hb]);
  return r.rows[0].id as string;
}
async function mkCheck(serverId: string | null, type: string, config: Record<string, unknown>, o: { name?: string; enabled?: boolean; interval?: number; results?: Array<"ok" | "fail">; detail?: unknown; failureThreshold?: number } = {}) {
  const name = o.name ?? String(config.unit ?? config.container ?? config.name ?? config.url);
  const c = await pool.query(
    `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity, enabled) VALUES ($1, $2, $3, $4, $5, $6, 1, 'critical', $7) RETURNING id`,
    [type, name, serverId, JSON.stringify(config), o.interval ?? 20, o.failureThreshold ?? 2, o.enabled ?? true]);
  const id = c.rows[0].id as string;
  for (const [i, status] of (o.results ?? []).entries()) {
    await pool.query(`INSERT INTO check_results (check_id, status, source, idempotency_key, detail, received_at) VALUES ($1, $2, 'agent', $3, $4, now() - ($5 * interval '1 second'))`,
      [id, status, `k:${id}:${i}`, JSON.stringify(status === "fail" ? o.detail ?? { state: "inactive" } : {}), ((o.results ?? []).length - i) * 10]);
  }
  return id;
}
const unit = (serverId: string, name: string, active: string, o: { type?: string; crash?: boolean; lastResult?: string } = {}) =>
  pool.query(`INSERT INTO server_systemd_units (server_id, unit_type, name, active_state, enabled_state, restart_count, crash_looping, last_result) VALUES ($1, $2, $3, $4, 'enabled', 0, $5, $6)`, [serverId, o.type ?? "service", name, active, o.crash ?? false, o.lastResult ?? null]);
const container = (serverId: string, name: string, status: string, image = "app:1", health: string | null = null) =>
  pool.query(`INSERT INTO server_docker_containers (server_id, name, image, status, health, restart_count) VALUES ($1, $2, $3, $4, $5, 0)`, [serverId, name, image, status, health]);
const pm2 = (serverId: string, owner: string, name: string, status: string) =>
  pool.query(`INSERT INTO server_pm2_processes (server_id, owner, name, status, restarts, crash_looping, started_at) VALUES ($1, $2, $3, $4, 0, false, now() - interval '3 hours')`, [serverId, owner, name, status]);

describe.skipIf(!hasDb)("dashboard API (real Postgres)", () => {
  beforeEach(async () => {
    await reset(pool);
    await pool.query("TRUNCATE server_docker_containers, server_systemd_units, server_pm2_processes, server_resource_metrics, status_events CASCADE");
    await pool.query("INSERT INTO admins (id, email, password_hash) VALUES ($1, 'a@x', 'x:y') ON CONFLICT DO NOTHING", [admin.id]);
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });

  describe("server health (GET /api/servers, /api/servers/[id])", () => {
    it("is healthy when connected and every active check passes; envelope + ServerDto fields", async () => {
      const id = await mkServer("web-1", { env: "aws" });
      await mkCheck(id, "systemd_service", { unit: "nginx.service" }, { results: ["ok", "ok"] });
      await unit(id, "nginx.service", "active");
      const { GET } = await import("../../src/app/api/servers/route");
      const body = await json(await GET());
      expect(body.success).toBe(true); expect(body.message).toBeNull();
      const s = body.data.servers[0];
      expect(s).toMatchObject({ id, name: "web-1", hostLabel: "web-1.internal", environment: "aws", agentStatus: "connected", healthStatus: "healthy", healthReasons: [], cpuPercent: 12, memPercent: 85, diskPercent: 95, checkIntervalSec: 20 });
      expect(s.checks).toEqual({ total: 1, passing: 1, failing: 0, active: 1, disabled: 0 });
      expect(s.services).toEqual({ running: 1, failed: 0, stopped: 0, total: 1 });
      expect(Object.keys(s.agent).sort()).toEqual(["cpuPercent", "hostname", "ip", "lastError", "lastErrorAt", "memMb", "os", "uptimeSec", "version"]);
    });

    it("is unhealthy with human reasons for a stopped service and an unhealthy container; databases counted", async () => {
      const id = await mkServer("db-1");
      await mkCheck(id, "systemd_service", { unit: "redis.service" }, { results: ["ok", "fail", "fail"], detail: { state: "inactive" } });
      await unit(id, "redis.service", "inactive");
      await mkCheck(id, "docker_container", { container: "sutra-api" }, { results: ["fail", "fail"], detail: { state: "Up 2 hours (unhealthy)" } });
      await container(id, "sutra-api", "Up 2 hours (unhealthy)");
      await container(id, "pg", "Up 1 hour", "postgres:16"); // present on the host but NOT monitored (no check): not counted
      const { GET } = await import("../../src/app/api/servers/[id]/route");
      const s = (await json(await GET(req(`/api/servers/${id}`), ctx(id)))).data.server;
      expect(s.healthStatus).toBe("unhealthy");
      expect(s.healthReasons).toEqual(expect.arrayContaining(["Redis service is stopped", "Docker container sutra-api is unhealthy"]));
      expect(s.docker).toEqual({ running: 0, failed: 1, stopped: 0, total: 1 }); // only monitored components are counted
      expect(s.services).toEqual({ running: 0, failed: 0, stopped: 1, total: 1 });
      expect(s.databases.total).toBe(1); // the monitored redis service (the unmonitored postgres container is not counted)
      expect(s.failing.map((f: any) => f.name).sort()).toEqual(["redis.service", "sutra-api"]);
      expect(s.failing[0]).toMatchObject({ category: expect.any(String), since: expect.anything() });
    });

    it("a service or container whose check is switched off is not counted or shown as failed", async () => {
      const id = await mkServer("off-1");
      await mkCheck(id, "systemd_service", { unit: "worker.service" }, { enabled: false, results: ["fail", "fail"] });
      await unit(id, "worker.service", "failed");
      await mkCheck(id, "systemd_service", { unit: "api.service" }, { results: ["ok", "ok"] });
      await unit(id, "api.service", "active");
      const { GET } = await import("../../src/app/api/servers/[id]/route");
      const s = (await json(await GET(req(`/api/servers/${id}`), ctx(id)))).data.server;
      expect(s.services).toEqual({ running: 1, failed: 0, stopped: 0, total: 1 });
    });

    it("disabled and paused checks never count; stale/offline agents are unhealthy; pending is unknown", async () => {
      const id = await mkServer("a");
      await mkCheck(id, "systemd_service", { unit: "x.service" }, { enabled: false, results: ["fail", "fail"] });
      const { GET } = await import("../../src/app/api/servers/route");
      let servers = (await json(await GET())).data.servers;
      expect(servers[0].healthStatus).toBe("healthy"); expect(servers[0].checks).toMatchObject({ failing: 0, disabled: 1, active: 0 });
      await pool.query("UPDATE servers SET last_heartbeat = now() - interval '5 minutes' WHERE id = $1", [id]);
      servers = (await json(await GET())).data.servers;
      expect(servers[0]).toMatchObject({ agentStatus: "stale", healthStatus: "unhealthy" });
      await pool.query("UPDATE servers SET last_heartbeat = now() - interval '2 hours' WHERE id = $1", [id]);
      expect((await json(await GET())).data.servers[0]).toMatchObject({ agentStatus: "offline", healthStatus: "unhealthy" });
      const p = await mkServer("pending", { status: "pending", hbAgeSec: null });
      expect((await json(await GET())).data.servers.find((s: any) => s.id === p)).toMatchObject({ agentStatus: "pending", healthStatus: "unknown" });
    });

    it("POST / PUT alias / DELETE / enrollment use the envelope and keep their status codes; 404 is an envelope too", async () => {
      const { POST } = await import("../../src/app/api/servers/route");
      const created = await POST(req("/api/servers", { method: "POST", body: { displayName: "New", hostname: "new.local", hosting: "aws", awsInstanceId: "i-123", awsRegion: "us-east-1" } }));
      expect(created.status).toBe(201);
      const server = (await json(created)).data.server;
      expect(server).toMatchObject({ name: "New", environment: "aws", awsInstanceId: "i-123", agentStatus: "pending", healthStatus: "unknown" });
      const bad = await POST(req("/api/servers", { method: "POST", body: { displayName: "" } }));
      expect(bad.status).toBe(400); expect(await json(bad)).toEqual({ success: false, data: null, message: expect.any(String) });
      const { PUT, PATCH, DELETE, GET } = await import("../../src/app/api/servers/[id]/route");
      const put = await PUT(req(`/api/servers/${server.id}`, { method: "PUT", body: { displayName: "Renamed", checkIntervalSec: 60 } }), ctx(server.id));
      expect(put.status).toBe(200); expect((await json(put)).data.server).toMatchObject({ name: "Renamed", checkIntervalSec: 60 });
      expect((await PATCH(req("/x", { method: "PATCH", body: { checkIntervalSec: 15 } }), ctx(server.id))).status).toBe(400);
      const { POST: enroll } = await import("../../src/app/api/servers/[id]/enrollment/route");
      const e = await enroll(req("/x", { method: "POST" }), ctx(server.id));
      expect(e.status).toBe(201); expect((await json(e)).data).toMatchObject({ token: expect.any(String), expiresAt: expect.anything() });
      expect((await json(await DELETE(req("/x", { method: "DELETE" }), ctx(server.id))))).toEqual({ success: true, data: { deleted: true }, message: null });
      const gone = await GET(req("/x"), ctx(server.id));
      expect(gone.status).toBe(404); expect((await json(gone)).success).toBe(false);
    });
  });

  describe("docker / services / metrics / checks endpoints", () => {
    it("docker: normalised statuses, ?status= filter, unfiltered counts, monitored flag", async () => {
      const id = await mkServer("d");
      await container(id, "web", "Up 3 hours"); await container(id, "bad", "Up 1 minute (unhealthy)"); await container(id, "done", "Exited (0) 2 hours ago"); await container(id, "crashed", "Exited (137) 1 hour ago");
      const checkId = await mkCheck(id, "docker_container", { container: "web" }, { results: ["ok"] });
      const { GET } = await import("../../src/app/api/servers/[id]/docker/route");
      const all = (await json(await GET(req(`/x`), ctx(id)))).data;
      expect(all.counts).toEqual({ running: 1, failed: 2, stopped: 1, total: 4 });
      expect(all.containers.find((c: any) => c.name === "web")).toMatchObject({ status: "running", uptime: "3 hours", monitored: true, checkId, category: "docker" });
      const failed = (await json(await GET(req(`/x?status=failed`), ctx(id)))).data;
      expect(failed.containers.map((c: any) => c.name).sort()).toEqual(["bad", "crashed"]);
      expect(failed.counts.total).toBe(4);
      expect((await GET(req(`/x?status=nope`), ctx(id))).status).toBe(400);
    });

    it("services: services + timers + PM2 (kind=process), status and kind filters", async () => {
      const id = await mkServer("s");
      await unit(id, "nginx.service", "active"); await unit(id, "redis.service", "inactive"); await unit(id, "app.service", "failed"); await unit(id, "backup.timer", "active", { type: "timer", lastResult: "exit-code" });
      await pm2(id, "ubuntu", "api", "online"); await pm2(id, "ubuntu", "worker", "errored");
      const { GET } = await import("../../src/app/api/servers/[id]/services/route");
      const all = (await json(await GET(req(`/x`), ctx(id)))).data;
      expect(all.counts).toEqual({ running: 2, failed: 3, stopped: 1, total: 6 });
      expect((await json(await GET(req(`/x?kind=process`), ctx(id)))).data.services.map((s: any) => `${s.owner}/${s.name}`)).toEqual(["ubuntu/api", "ubuntu/worker"]);
      const failedSvc = (await json(await GET(req(`/x?kind=service&status=failed`), ctx(id)))).data;
      expect(failedSvc.services.map((s: any) => s.name)).toEqual(["app.service"]);
      expect(failedSvc.counts).toEqual({ running: 1, failed: 1, stopped: 1, total: 3 });
      const timer = (await json(await GET(req(`/x?kind=timer`), ctx(id)))).data.services[0];
      expect(timer).toMatchObject({ kind: "timer", status: "failed", error: "last run: exit-code" });
      const redis = all.services.find((s: any) => s.name === "redis.service");
      expect(redis).toMatchObject({ kind: "service", category: "database", status: "stopped" });
      expect(all.services.find((s: any) => s.name === "api")).toMatchObject({ kind: "process", status: "running", owner: "ubuntu", uptime: expect.stringMatching(/^3h/) });
    });

    it("metrics: status from resource_thresholds, bucketed trend, range validation", async () => {
      const id = await mkServer("m");
      await pool.query("UPDATE resource_thresholds SET warning_pct = 60, critical_pct = 99 WHERE metric = 'cpu'");
      await pool.query(`INSERT INTO server_resource_metrics (server_id, cpu_percent, mem_percent, disk_percent, recorded_at) VALUES ($1, 10, 20, 30, now() - interval '30 minutes'), ($1, 20, 40, 50, now() - interval '29 minutes'), ($1, 5, 5, 5, now() - interval '3 days')`, [id]);
      const { GET } = await import("../../src/app/api/servers/[id]/metrics/route");
      const d = (await json(await GET(req(`/x?range=1H`), ctx(id)))).data;
      expect(d.current.cpu).toEqual({ percent: 12, status: "ok", warningAt: 60, criticalAt: 99 });
      expect(d.current.memory).toMatchObject({ percent: 85, status: "warning" });
      expect(d.current.disk).toMatchObject({ percent: 95, status: "critical" });
      expect(d.trend.length).toBeGreaterThanOrEqual(1); expect(d.trend.length).toBeLessThanOrEqual(2);
      expect(d.trend[0]).toEqual({ at: expect.anything(), cpuPercent: expect.any(Number), memPercent: expect.any(Number), diskPercent: expect.any(Number) });
      expect((await json(await GET(req(`/x?range=7D`), ctx(id)))).data.trend.length).toBeGreaterThanOrEqual(2);
      expect((await GET(req(`/x?range=2Y`), ctx(id))).status).toBe(400);
      await pool.query("UPDATE resource_thresholds SET warning_pct = 80, critical_pct = 90 WHERE metric = 'cpu'");
    });

    it("checks: CheckDto + summary + server-side filters", async () => {
      const id = await mkServer("c");
      const a = await mkCheck(id, "systemd_service", { unit: "nginx.service" }, { results: ["ok", "ok"], interval: 30 });
      await mkCheck(id, "systemd_service", { unit: "redis.service" }, { results: ["fail", "fail"], interval: 30, detail: { state: "inactive", reason: "unit stopped" } });
      await mkCheck(id, "docker_container", { container: "web" }, { results: ["ok"], interval: 60, enabled: false });
      await mkCheck(id, "pm2_process", { owner: "ubuntu", name: "api" }, { name: "pm2:ubuntu/api", interval: 60 });
      const { GET } = await import("../../src/app/api/servers/[id]/checks/route");
      const d = (await json(await GET(req(`/x`), ctx(id)))).data;
      expect(d.summary).toEqual({ total: 4, passing: 1, failing: 1, active: 3, disabled: 1 });
      const nginx = d.checks.find((c: any) => c.id === a);
      expect(nginx).toEqual({
        id: a, serverId: id, name: "nginx.service", checkType: "systemd_service", target: "nginx.service", category: "service", status: "passing", enabled: true, frequencySec: 30,
        lastChecked: expect.anything(), lastSuccess: expect.anything(), lastFailure: null, failureReason: null, severity: "critical", hasOpenIncident: false
      });
      expect(d.checks.find((c: any) => c.target === "redis.service")).toMatchObject({ status: "failing", failureReason: "unit stopped", lastFailure: expect.anything() });
      expect(d.checks.find((c: any) => c.target === "ubuntu/api")).toMatchObject({ status: "unknown", category: "process" });
      const q = async (s: string) => (await json(await GET(req(`/x?${s}`), ctx(id)))).data;
      expect((await q("status=failing")).checks).toHaveLength(1);
      expect((await q("status=disabled")).checks.map((c: any) => c.target)).toEqual(["web"]);
      expect((await q("enabled=false")).checks).toHaveLength(1);
      expect((await q("type=systemd_service")).checks).toHaveLength(2);
      expect((await q("category=process")).checks).toHaveLength(1);
      expect((await q("q=REDIS")).checks).toHaveLength(1);
      expect((await q("frequency=30")).checks).toHaveLength(2);
      expect((await q("status=failing")).summary.total).toBe(4); // summary is not filtered
      expect((await GET(req(`/x?status=bogus`), ctx(id))).status).toBe(400);
    });
  });

  describe("configuration (GET/PUT /api/servers/[id]/configuration)", () => {
    async function setup() {
      const id = await mkServer("cfg", { env: "aws" });
      const ids = {
        svc: await mkCheck(id, "systemd_service", { unit: "nginx.service" }, { results: ["ok"] }),
        redis: await mkCheck(id, "systemd_service", { unit: "worker.service" }, { results: ["fail", "fail"] }),
        dock: await mkCheck(id, "docker_container", { container: "web" }, { results: ["ok"] }),
        pg: await mkCheck(id, "docker_container", { container: "postgres" }, { results: ["ok"] }),
        pm: await mkCheck(id, "pm2_process", { owner: "ubuntu", name: "api" }, { name: "pm2:ubuntu/api", results: ["ok"] }),
        site: await mkCheck(null, "website", { url: "https://example.com" }, { results: ["ok"] }),
      };
      await unit(id, "nginx.service", "active"); await unit(id, "worker.service", "inactive");
      await container(id, "web", "Up 1 hour"); await container(id, "postgres", "Up 1 hour", "postgres:16"); await pm2(id, "ubuntu", "api", "online");
      await unit(id, "idle.service", "inactive");
      return { id, ids };
    }
    const enabled = async (cid: string) => (await pool.query("SELECT enabled, disabled_by_category AS dbc FROM checks WHERE id = $1", [cid])).rows[0] as { enabled: boolean; dbc: boolean };

    it("GET returns ServerConfigurationDto", async () => {
      const { id } = await setup();
      const { GET } = await import("../../src/app/api/servers/[id]/configuration/route");
      const d = (await json(await GET(req("/x"), ctx(id)))).data;
      expect(d.server).toEqual({ id, name: "cfg", hostLabel: "cfg.internal", environment: "aws", awsInstanceId: null, awsRegion: null, osFamily: null });
      expect(d.monitoring).toEqual({ services: true, docker: true, processes: true, databases: true });
      expect(d.checkIntervalSec).toBe(20);
      expect(d.components.find((c: any) => c.name === "postgres")).toMatchObject({ kind: "container", category: "database", monitored: true, status: "running" });
      expect(d.components.find((c: any) => c.name === "idle.service")).toMatchObject({ kind: "service", monitored: false, checkId: null, status: "stopped" });
      expect(d.components.find((c: any) => c.name === "api")).toMatchObject({ kind: "pm2", owner: "ubuntu", category: "process" });
    });

    it("PUT frequency applies to every agent-evaluated check (not to websites) and the server; invalid values change nothing", async () => {
      const { id, ids } = await setup();
      const { PUT } = await import("../../src/app/api/servers/[id]/configuration/route");
      const res = await PUT(req("/x", { method: "PUT", body: { checkIntervalSec: 10, displayName: "Renamed" } }), ctx(id));
      expect(res.status).toBe(200);
      expect((await json(res)).data).toMatchObject({ checkIntervalSec: 10, server: { name: "Renamed" } });
      const iv = async (cid: string) => (await pool.query("SELECT interval_sec FROM checks WHERE id = $1", [cid])).rows[0].interval_sec;
      expect([await iv(ids.svc), await iv(ids.dock), await iv(ids.pm)]).toEqual([10, 10, 10]);
      expect(await iv(ids.site)).toBe(20);
      const bad = await PUT(req("/x", { method: "PUT", body: { displayName: "Other", checkIntervalSec: 15 } }), ctx(id));
      expect(bad.status).toBe(400);
      expect((await pool.query("SELECT display_name, check_interval_sec FROM servers WHERE id = $1", [id])).rows[0]).toEqual({ display_name: "Renamed", check_interval_sec: 10 });
      const audit = await pool.query("SELECT action FROM audit_log WHERE target_id = $1 AND action = 'server.configuration_update'", [id]);
      expect(audit.rowCount).toBe(1);
    });

    it("category switch OFF disables its checks (health ignores them); ON restores only what the switch disabled", async () => {
      const { id, ids } = await setup();
      await pool.query("UPDATE checks SET enabled = false WHERE id = $1", [ids.dock]); // operator turned this one off by hand
      const { PUT } = await import("../../src/app/api/servers/[id]/configuration/route");
      const { GET: getServer } = await import("../../src/app/api/servers/[id]/route");
      expect((await json(await getServer(req("/x"), ctx(id)))).data.server).toMatchObject({ healthStatus: "unhealthy" }); // redis failing

      const off = await json(await PUT(req("/x", { method: "PUT", body: { monitoring: { services: false } } }), ctx(id)));
      expect(off.data.monitoring).toEqual({ services: false, docker: true, processes: true, databases: true });
      expect(await enabled(ids.svc)).toEqual({ enabled: false, dbc: true });
      expect(await enabled(ids.redis)).toEqual({ enabled: false, dbc: true });
      expect(await enabled(ids.pg)).toEqual({ enabled: true, dbc: false }); // databases is its own category
      expect(await enabled(ids.site)).toEqual({ enabled: true, dbc: false });
      const s = (await json(await getServer(req("/x"), ctx(id)))).data.server;
      expect(s.healthStatus).toBe("healthy"); expect(s.healthReasons).toEqual([]); expect(s.checks.disabled).toBe(3); // nginx + worker (by the switch) + web (by hand)

      const on = await json(await PUT(req("/x", { method: "PUT", body: { monitoring: { services: true } } }), ctx(id)));
      expect(on.data.monitoring.services).toBe(true);
      expect(await enabled(ids.svc)).toEqual({ enabled: true, dbc: false });
      expect(await enabled(ids.redis)).toEqual({ enabled: true, dbc: false });
      expect(await enabled(ids.dock)).toEqual({ enabled: false, dbc: false }); // stays off: the operator had it off
      expect((await json(await getServer(req("/x"), ctx(id)))).data.server.healthStatus).toBe("unhealthy");

      await PUT(req("/x", { method: "PUT", body: { monitoring: { databases: false, processes: false } } }), ctx(id));
      expect((await enabled(ids.pg)).enabled).toBe(false); expect((await enabled(ids.pm)).enabled).toBe(false); expect((await enabled(ids.svc)).enabled).toBe(true);
    });

    it("component toggles reuse the components logic; ON is refused (409) while its category is switched off", async () => {
      const { id, ids } = await setup();
      const { PUT } = await import("../../src/app/api/servers/[id]/configuration/route");
      const r = await json(await PUT(req("/x", { method: "PUT", body: { components: [{ kind: "service", name: "nginx.service", monitor: false }, { kind: "service", name: "idle.service", monitor: true }] } }), ctx(id)));
      expect(r.data.components.find((c: any) => c.name === "nginx.service")).toMatchObject({ monitored: false });
      expect(r.data.components.find((c: any) => c.name === "idle.service")).toMatchObject({ monitored: true, checkId: expect.any(String) });
      expect((await enabled(ids.svc)).enabled).toBe(false);
      await PUT(req("/x", { method: "PUT", body: { monitoring: { docker: false } } }), ctx(id));
      const refused = await PUT(req("/x", { method: "PUT", body: { components: [{ kind: "container", name: "web", monitor: true }] } }), ctx(id));
      expect(refused.status).toBe(409);
      expect((await enabled(ids.dock)).enabled).toBe(false);
      const both = await PUT(req("/x", { method: "PUT", body: { monitoring: { docker: true }, components: [{ kind: "container", name: "web", monitor: true }] } }), ctx(id));
      expect(both.status).toBe(200); expect((await enabled(ids.dock)).enabled).toBe(true);
      const invalid = await PUT(req("/x", { method: "PUT", body: { components: [{ kind: "service", name: "bad name; rm", monitor: true }] } }), ctx(id));
      expect(invalid.status).toBe(400);
    });

    it("RBAC: a viewer can read the configuration but cannot PUT it (and nothing changes)", async () => {
      const { id } = await setup();
      const { GET, PUT } = await import("../../src/app/api/servers/[id]/configuration/route");
      getCurrentAdmin.mockResolvedValue(viewer);
      expect((await GET(req("/x"), ctx(id))).status).toBe(200);
      const res = await PUT(req("/x", { method: "PUT", body: { checkIntervalSec: 10 } }), ctx(id));
      expect(res.status).toBe(403); expect(await json(res)).toEqual({ success: false, data: null, message: "Forbidden" });
      expect((await pool.query("SELECT check_interval_sec FROM servers WHERE id = $1", [id])).rows[0].check_interval_sec).toBe(20);
      const { PUT: putServer } = await import("../../src/app/api/servers/[id]/route");
      expect((await putServer(req("/x", { method: "PUT", body: { displayName: "x" } }), ctx(id))).status).toBe(403);
      getCurrentAdmin.mockResolvedValue(null);
      expect((await GET(req("/x"), ctx(id))).status).toBe(401);
    });

    it("heartbeat auto-provisioning creates NO new checks for a category that is OFF (and still stores inventory)", async () => {
      const { hashSecret } = await import("../../src/lib/agent-crypto");
      const { POST } = await import("../../src/app/api/agent/heartbeat/route");
      const id = await mkServer("hb");
      await pool.query("INSERT INTO agent_credentials (server_id, credential_hash) VALUES ($1, $2)", [id, hashSecret("cred")]);
      await pool.query(`UPDATE servers SET monitoring_config = '{"services": false, "docker": true, "processes": false, "databases": false}' WHERE id = $1`, [id]);
      const beat = (seq: number) => POST(new NextRequest("http://x/api/agent/heartbeat", {
        method: "POST", headers: { authorization: "Bearer cred", "content-type": "application/json" }, body: JSON.stringify({
          sequence: seq, agentVersion: "t", resources: { cpuPercent: 5 }, collectors: { systemd: true, docker: true },
          docker: [{ name: "web", status: "Up 2 hours", image: "img", restartCount: 0 }, { name: "pgdb", status: "Up 2 hours", image: "postgres:16", restartCount: 0 }],
          systemd: { services: [{ unit: "nginx.service", active: "active", enabled: "enabled", nRestarts: 0 }], timers: [{ unit: "t.timer", active: "active", lastResult: "success", nRestarts: 0 }] },
          pm2: [{ owner: "ubuntu", ok: true, processes: [{ name: "api", status: "online", restarts: 0 }] }],
        })
      }));
      expect((await beat(1000)).status).toBe(200);
      const names = (await pool.query("SELECT name FROM checks WHERE server_id = $1 ORDER BY name", [id])).rows.map((r) => r.name);
      expect(names).toEqual(["web"]); // docker ON; services, timers, databases (pgdb) and PM2 are OFF
      expect((await pool.query("SELECT count(*)::int n FROM server_systemd_units")).rows[0].n).toBe(2);
      expect((await pool.query("SELECT count(*)::int n FROM server_pm2_processes")).rows[0].n).toBe(1);
      await pool.query(`UPDATE servers SET monitoring_config = DEFAULT WHERE id = $1`, [id]);
      await beat(1001);
      expect((await pool.query("SELECT count(*)::int n FROM checks WHERE server_id = $1", [id])).rows[0].n).toBe(5);
    });
  });

  describe("agents, incidents, notifications, dashboard summary", () => {
    it("agents: AgentsResponse with q/status/hosting/sort/paging; summary stays unfiltered", async () => {
      await mkServer("alpha", { env: "aws" }); await mkServer("beta", { hbAgeSec: 3600 }); await mkServer("gamma", { status: "pending", hbAgeSec: null }); await mkServer("delta", { hbAgeSec: 300 });
      const { GET } = await import("../../src/app/api/agents/route");
      const all = (await json(await GET(req("/api/agents")))).data;
      expect(all.summary).toEqual({ total: 4, healthy: 1, stale: 1, offline: 1, pending: 1 });
      expect(all.agents[0]).toEqual(expect.objectContaining({ serverName: "alpha", environment: "aws", status: "connected", checkIntervalSec: 20, lastError: null }));
      expect(all.page).toBeUndefined();
      const q = async (s: string) => (await json(await GET(req(`/api/agents?${s}`)))).data;
      expect((await q("status=offline")).agents.map((a: any) => a.serverName)).toEqual(["beta"]);
      expect((await q("hosting=aws")).agents).toHaveLength(1);
      expect((await q("q=GAM")).agents.map((a: any) => a.serverName)).toEqual(["gamma"]);
      expect((await q("sort=name&order=desc")).agents.map((a: any) => a.serverName)).toEqual(["gamma", "delta", "beta", "alpha"]);
      const paged = await q("sort=name&page=2&pageSize=3");
      expect(paged.agents).toHaveLength(1); expect(paged.page).toEqual({ page: 2, pageSize: 3, totalItems: 4 });
      expect((await q("status=offline")).summary.total).toBe(4);
      expect((await GET(req("/api/agents?status=zzz"))).status).toBe(400);
    });

    it("pm2: GET /api/pm2 — every process (mapped fields) + every active/stale server (even with no PM2 data yet); non-envelope, 401 signed out", async () => {
      const withData = await mkServer("has-pm2", { env: "aws" });
      const bare = await mkServer("bare-server"); // never reported PM2
      await mkServer("stale-server", { status: "stale" }); // still live, just stale — included
      const revoked = await mkServer("gone");
      await pool.query("UPDATE servers SET revoked_at = now() WHERE id = $1", [revoked]);
      await pm2(withData, "deploy", "api", "online");
      await pm2(withData, "deploy", "worker", "errored");
      const { GET } = await import("../../src/app/api/pm2/route");
      const body = await (await GET()).json() as { processes: any[]; servers: any[] };
      expect(body.processes).toHaveLength(2);
      const apiProc = body.processes.find((p) => p.name === "api");
      expect(apiProc).toMatchObject({ serverId: withData, serverName: "has-pm2", owner: "deploy", name: "api", status: "online", restarts: 0, unstableRestarts: 0, crashLooping: false, monitored: false, checkId: null });
      expect(Object.keys(apiProc).sort()).toEqual(["checkId", "cpuPercent", "crashLooping", "execMode", "memoryBytes", "monitored", "name", "owner", "pid", "pmId", "restarts", "serverId", "serverName", "startedAt", "status", "unstableRestarts", "updatedAt"]);
      const serverIds = body.servers.map((s: any) => s.id);
      expect(serverIds).toEqual(expect.arrayContaining([withData, bare]));
      expect(serverIds).not.toContain(revoked); // revoked servers never appear
      expect(body.servers.find((s: any) => s.id === bare)).toMatchObject({ name: "bare-server", agentVersion: null }); // the gap the fleet page renders as "No PM2 data yet"

      getCurrentAdmin.mockResolvedValue(viewer); // a read-only viewer can still see it
      expect((await GET()).status).toBe(200);
      getCurrentAdmin.mockResolvedValue(null);
      const denied = await GET();
      expect(denied.status).toBe(401); // unlike every other route, not wrapped in the {success,data,message} envelope
      expect(await denied.json()).toEqual({ error: "Unauthorized" });
    });

    it("pm2: monitored is true only when an enabled, non-archived check matches owner/name (config, falling back to the check's own name)", async () => {
      const sid = await mkServer("web-1");
      await pm2(sid, "deploy", "api", "online"); // has an enabled check -> monitored
      await pm2(sid, "deploy", "logrotate-helper", "online"); // no check at all -> not monitored
      await pm2(sid, "deploy", "worker", "online"); // has a check, but it's disabled -> not monitored
      await pm2(sid, "deploy", "old-job", "online"); // has a check, but it's archived -> not monitored
      await mkCheck(sid, "pm2_process", { owner: "deploy", name: "api" }, { enabled: true });
      await mkCheck(sid, "pm2_process", { owner: "deploy", name: "worker" }, { enabled: false });
      const archived = await mkCheck(sid, "pm2_process", { owner: "deploy", name: "old-job" }, { enabled: true });
      await pool.query("UPDATE checks SET archived_at = now() WHERE id = $1", [archived]);

      const { GET } = await import("../../src/app/api/pm2/route");
      const body = await (await GET()).json() as { processes: any[] };
      const byName = Object.fromEntries(body.processes.map((p) => [p.name, p]));

      expect(byName.api.monitored).toBe(true);
      expect(byName.api.checkId).toBeTruthy();
      expect(byName["logrotate-helper"]).toMatchObject({ monitored: false, checkId: null });
      expect(byName.worker).toMatchObject({ monitored: false });
      expect(byName["old-job"]).toMatchObject({ monitored: false, checkId: null });
    });

    it("incidents: worker recovery sets auto_resolved, manual resolve clears it; IncidentDto statuses, details and filters", async () => {
      const sid = await mkServer("inc", { env: "aws" });
      const cid = await mkCheck(sid, "systemd_service", { unit: "redis.service" }, { results: ["fail", "fail"], detail: { state: "inactive", reason: "unit is not loaded on this host", recentLogs: ["password=hunter2"] } });
      const check = (await pool.query(`SELECT id, check_type AS "checkType", name, config, server_id AS "serverId", interval_sec AS "intervalSec", failure_threshold AS "failureThreshold", recovery_threshold AS "recoveryThreshold", severity FROM checks WHERE id = $1`, [cid])).rows[0] as Check;
      const run = async () => { const c = await pool.connect(); try { await evaluateIncident(c, check, 0); } finally { c.release(); } };
      await run();
      const { GET } = await import("../../src/app/api/incidents/route");
      let list = (await json(await GET(req("/api/incidents")))).data.incidents;
      expect(list).toHaveLength(1);
      expect(list[0]).toEqual({
        id: expect.any(String), title: "Database unhealthy: redis.service", status: "open", acknowledged: false, severity: "critical", serverId: sid, serverName: "inc", environment: "aws",
        type: "Database unhealthy", category: "database", target: "redis.service", createdAt: expect.anything(), resolvedAt: null, autoResolved: false, resolutionType: null,
        errorDetails: "unit is not loaded on this host", checkId: cid, hasReport: false, escalatedAt: null,
      });
      expect(JSON.stringify(list)).not.toMatch(/hunter2/); // raw logs are admin-only
      await pool.query("INSERT INTO check_results (check_id, status, source, idempotency_key) VALUES ($1, 'ok', 'agent', 'ok1')", [cid]);
      await run();
      expect((await pool.query("SELECT status, auto_resolved FROM incidents")).rows[0]).toEqual({ status: "resolved", auto_resolved: true });
      list = (await json(await GET(req("/api/incidents")))).data.incidents;
      expect(list[0]).toMatchObject({ status: "auto_resolved", autoResolved: true, resolutionType: "auto", resolvedAt: expect.anything() });

      // a second incident, resolved by a human
      await pool.query("INSERT INTO check_results (check_id, status, source, idempotency_key) VALUES ($1, 'fail', 'agent', 'f1'), ($1, 'fail', 'agent', 'f2')", [cid]);
      await run();
      const open = (await json(await GET(req("/api/incidents?status=open")))).data.incidents;
      expect(open).toHaveLength(1);
      const { PATCH } = await import("../../src/app/api/incidents/[id]/route");
      expect((await PATCH(req("/x", { method: "PATCH", body: { action: "resolve" } }), ctx(open[0].id))).status).toBe(200);
      expect((await pool.query("SELECT auto_resolved FROM incidents WHERE id = $1", [open[0].id])).rows[0].auto_resolved).toBe(false);
      const q = async (s: string) => (await json(await GET(req(`/api/incidents?${s}`)))).data.incidents;
      expect((await q("status=resolved")).map((i: any) => i.resolutionType)).toEqual(["manual"]);
      expect((await q("status=auto_resolved")).map((i: any) => i.resolutionType)).toEqual(["auto"]);
      expect(await q("autoResolved=true")).toHaveLength(1);
      expect(await q("hosting=on_prem")).toHaveLength(0);
      expect(await q(`serverId=${sid}&severity=critical&q=redis`)).toHaveLength(2);
      expect(await q("type=Service%20down")).toHaveLength(0);
      expect((await GET(req("/api/incidents?status=nope"))).status).toBe(400);
      const events = (await pool.query("SELECT type FROM status_events ORDER BY id")).rows.map((r) => r.type);
      expect(events).toEqual(expect.arrayContaining(["incident.created", "service.failed", "incident.auto_resolved", "service.recovered", "incident.resolved"]));
    });

    it("notifications/history: NotificationDto with mapped statuses and channel labels; dashboard rows excluded", async () => {
      const sid = await mkServer("n", { env: "aws" });
      const cid = await mkCheck(sid, "docker_container", { container: "web" }, { results: ["fail", "fail"] });
      const inc = (await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 's') RETURNING id", [cid])).rows[0].id;
      const add = (channel: string, event: string, status: string, extra = "") => pool.query(`INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, status, attempts, error_detail, skip_reason) VALUES ($1, $2, $3, $4, $5, 3, $6, $7)`,
        [inc, channel, event, `${channel}:${event}:${status}`, status, extra || null, status === "skipped" ? "channel_not_configured: x" : null]);
      await add("teams", "failure", "sent"); await add("smtp", "failure", "exhausted", "SMTP down"); await add("power_automate", "failure", "skipped"); await add("teams", "recovery", "sending"); await add("dashboard", "failure", "sent"); await add("smtp", "reminder", "retrying");
      const { GET } = await import("../../src/app/api/notifications/history/route");
      const d = (await json(await GET(req("/api/notifications/history")))).data;
      expect(d.notifications).toHaveLength(5);
      const by = (ch: string, ev: string) => d.notifications.find((n: any) => n.channel === ch && n.eventType === ev);
      expect(by("teams", "failure")).toMatchObject({ channelLabel: "Microsoft Teams", status: "sent", severity: "critical", incidentTitle: "Docker container down: web", serverName: "n", environment: "aws", incidentId: inc, retryCount: 2, typeLabel: expect.any(String), error: null });
      expect(by("smtp", "failure")).toMatchObject({ channelLabel: "Email", status: "failed", error: "SMTP down" });
      expect(by("power_automate", "failure")).toMatchObject({ channelLabel: "Power Automate", status: "skipped", skipReason: "channel_not_configured: x" });
      expect(by("teams", "recovery").status).toBe("pending");
      expect(by("smtp", "reminder").status).toBe("retrying");
      expect(d.channels.find((c: any) => c.channel === "smtp")).toMatchObject({ failed: 1, pending: 1, sent: 0 });
      expect((await json(await GET(req("/api/notifications/history?status=failed")))).data.notifications).toHaveLength(1);
    });

    it("dashboard summary: DashboardSummaryDto", async () => {
      const a = await mkServer("a", { env: "aws" }); const b = await mkServer("b", { hbAgeSec: 3600 }); await mkServer("c", { status: "pending", hbAgeSec: null });
      const ok = await mkCheck(a, "systemd_service", { unit: "x.service" }, { results: ["ok"] });
      const bad = await mkCheck(b, "systemd_service", { unit: "y.service" }, { results: ["fail"] });
      await mkCheck(a, "docker_container", { container: "z" }, { enabled: false });
      const i1 = (await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 's') RETURNING id", [bad])).rows[0].id;
      await pool.query("INSERT INTO incidents (check_id, severity, summary, status, resolved_at, auto_resolved) VALUES ($1, 'warning', 's', 'resolved', now(), true)", [ok]);
      await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, status) VALUES ($1, 'teams', 'failure', 't1', 'exhausted'), ($1, 'smtp', 'failure', 't2', 'pending')", [i1]);
      const { GET } = await import("../../src/app/api/dashboard/summary/route");
      const d = (await json(await GET())).data;
      expect(d.servers).toEqual({ total: 3, healthy: 1, unhealthy: 1, unknown: 1, aws: 1, onPrem: 2 });
      expect(d.agents).toEqual({ total: 3, connected: 1, stale: 0, offline: 1 });
      expect(d.incidents).toEqual({ open: 1, critical: 1, autoResolvedToday: 1, resolvedToday: 0 });
      expect(d.checks).toEqual({ total: 3, passing: 1, failing: 1, disabled: 1 });
      expect(d.notifications).toEqual({ failedLast24h: 1, pending: 1 });
      expect(d.pipeline).toEqual({ status: expect.stringMatching(/ok|degraded|stopped/), reasons: expect.any(Array) });
    });
  });

  describe("real-time: status_events, /api/changes, /api/stream", () => {
    it("worker emits agent.disconnected (stale sweep) and server.health_changed once per transition", async () => {
      const id = await mkServer("rt");
      const cid = await mkCheck(id, "systemd_service", { unit: "x.service" }, { results: ["ok"] });
      const c = await pool.connect();
      try {
        await sweepServerHealth(c); // first value is stored silently
        expect((await pool.query("SELECT count(*)::int n FROM status_events")).rows[0].n).toBe(0);
        await pool.query("INSERT INTO check_results (check_id, status, source, idempotency_key) VALUES ($1, 'fail', 'agent', 'x1')", [cid]);
        await sweepServerHealth(c); await sweepServerHealth(c);
        await pool.query("UPDATE servers SET last_heartbeat = now() - interval '10 minutes' WHERE id = $1", [id]);
        await sweepServerStatuses(c);
      } finally { c.release(); }
      const rows = (await pool.query("SELECT type, subject, detail FROM status_events ORDER BY id")).rows;
      expect(rows.map((r) => r.type)).toEqual(["server.health_changed", "agent.disconnected"]);
      expect(rows[0]).toMatchObject({ subject: "rt", detail: "healthy -> unhealthy" });
    });

    it("heartbeat after being stale emits agent.connected", async () => {
      const { hashSecret } = await import("../../src/lib/agent-crypto");
      const { POST } = await import("../../src/app/api/agent/heartbeat/route");
      const id = await mkServer("back", { status: "stale", hbAgeSec: 3600 });
      await pool.query("INSERT INTO agent_credentials (server_id, credential_hash) VALUES ($1, $2)", [id, hashSecret("cred2")]);
      const res = await POST(new NextRequest("http://x/api/agent/heartbeat", { method: "POST", headers: { authorization: "Bearer cred2", "content-type": "application/json" }, body: JSON.stringify({ sequence: 5, resources: {} }) }));
      expect(res.status).toBe(200);
      expect((await pool.query("SELECT type, server_id FROM status_events")).rows).toEqual([{ type: "agent.connected", server_id: id }]);
    });

    it("/api/changes returns events after ?since with names, and the latest id", async () => {
      const id = await mkServer("ch");
      await pool.query("INSERT INTO status_events (type, server_id, subject, detail) VALUES ('service.failed', $1, 'nginx', 'x'), ('service.recovered', $1, 'nginx', 'y')", [id]);
      const { GET } = await import("../../src/app/api/changes/route");
      const first = (await json(await GET(req("/api/changes")))).data;
      expect(first.events).toEqual([]); expect(first.latestId).toBeGreaterThan(0);
      const all = (await json(await GET(req("/api/changes?since=0")))).data;
      expect(all.events.map((e: any) => e.type)).toEqual(["service.failed", "service.recovered"]);
      expect(all.events[0]).toEqual({ id: expect.any(Number), at: expect.anything(), type: "service.failed", serverId: id, serverName: "ch", subject: "nginx", detail: "x" });
      const after = (await json(await GET(req(`/api/changes?since=${all.events[0].id}`)))).data;
      expect(after.events).toHaveLength(1); expect(after.latestId).toBe(all.events[1].id);
      expect((await json(await GET(req(`/api/changes?since=${after.latestId}`)))).data.events).toEqual([]);
      getCurrentAdmin.mockResolvedValue(null);
      expect((await GET(req("/api/changes"))).status).toBe(401);
    });

    it("/api/stream: SSE headers, streams new events, heartbeat-safe, closes on abort; unauthenticated gets 401", async () => {
      process.env.MONITOR_STREAM_POLL_MS = "50";
      vi.resetModules();
      const { GET } = await import("../../src/app/api/stream/route");
      const id = await mkServer("sse");
      const ac = new AbortController();
      const res = await GET(new NextRequest("http://x/api/stream", { signal: ac.signal }));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
      expect(res.headers.get("cache-control")).toMatch(/no-transform/);
      expect(res.headers.get("x-accel-buffering")).toBe("no");
      const reader = res.body!.getReader(); const decoder = new TextDecoder();
      let text = "";
      const readUntil = async (re: RegExp) => { const until = Date.now() + 5000; while (!re.test(text) && Date.now() < until) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value); } };
      await readUntil(/: connected/);
      expect(text).toContain(": connected");
      await pool.query("INSERT INTO status_events (type, server_id, subject, detail) VALUES ('docker.failed', $1, 'web', 'down')", [id]);
      await readUntil(/event: status/);
      const data = text.split("\n").find((l) => l.startsWith("data: "))!;
      expect(JSON.parse(data.slice(6))).toMatchObject({ type: "docker.failed", serverId: id, serverName: "sse", subject: "web" });
      expect(text).toMatch(/\nid: \d+\n/);
      ac.abort();
      const end = await Promise.race([reader.read(), new Promise((r) => setTimeout(() => r("timeout"), 3000))]);
      expect(end).not.toBe("timeout");
      getCurrentAdmin.mockResolvedValue(null);
      expect((await GET(new NextRequest("http://x/api/stream"))).status).toBe(401);
      delete process.env.MONITOR_STREAM_POLL_MS;
    });

    it("retention purges events older than 7 days only", async () => {
      await pool.query("INSERT INTO status_events (type, at) VALUES ('agent.connected', now() - interval '8 days'), ('agent.connected', now() - interval '1 day')");
      await applyRetention(pool);
      expect((await pool.query("SELECT count(*)::int n FROM status_events")).rows[0].n).toBe(1);
    });
  });
});
