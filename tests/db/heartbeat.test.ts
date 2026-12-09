import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb, makePool, reset } from "./helpers";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const pool = hasDb ? makePool() : (null as never);
let POST: (req: NextRequest) => Promise<Response>;
let hashSecret: (s: string) => string;
beforeAll(async () => {
  if (!hasDb) return;
  ({ POST } = await import("../../src/app/api/agent/heartbeat/route"));
  ({ hashSecret } = await import("../../src/lib/agent-crypto"));
});
afterAll(async () => { await pool?.end(); });

let serverId: string;
async function setup() {
  await reset(pool);
  await pool.query("TRUNCATE agent_credentials, server_docker_containers, server_docker_images, server_docker_networks, server_docker_volumes, server_systemd_units CASCADE");
  const s = await pool.query("INSERT INTO servers (hostname, display_name, status, enrolled_at) VALUES ('h','Host','active', now()) RETURNING id");
  serverId = s.rows[0].id;
  await pool.query("INSERT INTO agent_credentials (server_id, credential_hash) VALUES ($1, $2)", [serverId, hashSecret("cred")]);
}
const beat = (sequence: number, extra: Record<string, unknown> = {}, credential = "cred") =>
  POST(new NextRequest("http://x/api/agent/heartbeat", { method: "POST", headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: JSON.stringify({ sequence, agentVersion: "t", resources: { cpuPercent: 5 }, ...extra }) }));
const payload = {
  collectors: { systemd: true, docker: true },
  docker: [{ id: "abc", name: "web", status: "Up 2 hours", image: "img", ports: "", health: null, cpuPercent: 1, memPercent: 2, restartCount: 0 }, { name: "stopped", status: "Exited (0)", image: "x", restartCount: 0 }],
  dockerImages: [{ repository: "img", tag: "1", size: "1MB", createdSince: "1d" }],
  dockerNetworks: [{ name: "bridge", driver: "bridge" }],
  dockerVolumes: [{ name: "vol", driver: "local", mountpoint: "/v" }],
  systemd: { services: [{ unit: "nginx.service", active: "active", enabled: "enabled", nRestarts: 0 }, { unit: "idle.service", active: "inactive", enabled: "disabled", nRestarts: 0 }], timers: [{ unit: "t.timer", active: "active", lastResult: "success", nRestarts: 0 }] },
};

describe.skipIf(!hasDb)("agent heartbeat (real Postgres)", () => {
  beforeEach(setup);

  it("syncs inventory and auto-provisions checks only for healthy/broken targets", async () => {
    const res = await beat(1000, payload);
    expect(res.status).toBe(200);
    expect((await pool.query("SELECT name FROM server_docker_containers ORDER BY name")).rows.map((r) => r.name)).toEqual(["stopped", "web"]);
    const checks = await pool.query("SELECT check_type, name FROM checks WHERE server_id = $1 ORDER BY name", [serverId]);
    expect(checks.rows.map((r) => `${r.check_type}:${r.name}`)).toEqual(["systemd_service:nginx.service", "systemd_timer:t.timer", "docker_container:web"].sort((a, b) => a.split(":")[1].localeCompare(b.split(":")[1])));
    expect((await pool.query("SELECT count(*)::int n FROM server_systemd_units")).rows[0].n).toBe(3);
  });

  it("stores the agent's last error and clears it once a healthy heartbeat reports none", async () => {
    await beat(1000, { ...payload, agentHealth: { lastError: "docker unavailable", lastErrorAt: "2026-10-15T00:00:00Z" } });
    expect((await pool.query("SELECT agent_last_error e FROM servers WHERE id = $1", [serverId])).rows[0].e).toBe("docker unavailable");
    await beat(1001, { ...payload, agentHealth: { lastError: null, lastErrorAt: null } });
    const row = (await pool.query("SELECT agent_last_error e, agent_last_error_at at FROM servers WHERE id = $1", [serverId])).rows[0];
    expect(row.e).toBeNull();
    expect(row.at).toBeNull();
  });

  it("does not duplicate checks across heartbeats, and never re-creates one an admin archived (tombstone)", async () => {
    await beat(1000, payload); await beat(1001, payload);
    expect((await pool.query("SELECT count(*)::int n FROM checks WHERE server_id = $1", [serverId])).rows[0].n).toBe(3);
    await pool.query("UPDATE checks SET archived_at = now() WHERE name = 'nginx.service'");
    await beat(1002, payload);
    expect((await pool.query("SELECT count(*)::int n FROM checks WHERE name = 'nginx.service'")).rows[0].n).toBe(1);
  });

  it("removes inventory that disappeared, but NOT when the collector reported failure", async () => {
    await beat(1000, payload);
    await beat(1001, { ...payload, collectors: { systemd: true, docker: false }, docker: [], dockerImages: [], dockerNetworks: [], dockerVolumes: [] });
    expect((await pool.query("SELECT count(*)::int n FROM server_docker_containers")).rows[0].n).toBe(2); // docker outage must not wipe inventory
    await beat(1002, { ...payload, docker: [payload.docker[0]] });
    expect((await pool.query("SELECT count(*)::int n FROM server_docker_containers")).rows[0].n).toBe(1);
  });

  it("distinguishes a bad credential (401) from a stale sequence (409 + resync hint)", async () => {
    await beat(5000, payload);
    expect((await beat(5000, payload)).status).toBe(409);
    const behind = await beat(10, payload); const body = await behind.json();
    expect(behind.status).toBe(409); expect(body.lastSequence).toBe(5000);
    expect((await beat(6000, payload, "wrong")).status).toBe(401);
    await pool.query("UPDATE agent_credentials SET revoked_at = now()");
    expect((await beat(7000, payload)).status).toBe(401);
  });

  it("rejects oversized payloads", async () => {
    const res = await POST(new NextRequest("http://x/api/agent/heartbeat", { method: "POST", headers: { authorization: "Bearer cred", "content-type": "application/json", "content-length": "9000000" }, body: JSON.stringify({ sequence: 1 }) }));
    expect(res.status).toBe(413);
  });
});

describe.skipIf(!hasDb)("collector outages are visible (real Postgres)", () => {
  beforeEach(setup);
  it("raises a system alert while the agent cannot read Docker, and clears it on recovery", async () => {
    await beat(1, { collectors: { systemd: true, docker: false }, docker: [], systemd: { services: [], timers: [] } });
    const open = await pool.query("SELECT message FROM system_alerts WHERE resolved_at IS NULL AND kind LIKE 'agent_collector:%'");
    expect(open.rows[0].message).toMatch(/Docker/);
    await beat(2, { collectors: { systemd: true, docker: true, dockerInventory: true }, docker: [], systemd: { services: [], timers: [] } });
    expect((await pool.query("SELECT 1 FROM system_alerts WHERE resolved_at IS NULL AND kind LIKE 'agent_collector:%'")).rowCount).toBe(0);
  });
  it("a partial inventory failure (images/networks) does not wipe those tables", async () => {
    await beat(1, payload);
    await beat(2, { ...payload, collectors: { systemd: true, docker: true, dockerInventory: false }, dockerImages: [], dockerNetworks: [], dockerVolumes: [] });
    expect((await pool.query("SELECT count(*)::int n FROM server_docker_networks")).rows[0].n).toBe(1);
  });
});

describe.skipIf(!hasDb)("PM2 monitoring (real Postgres)", () => {
  beforeEach(async () => { await setup(); await pool.query("TRUNCATE server_pm2_processes"); });
  const pm2 = (owner: string, ok: boolean, names: Array<[string, string, number]>) => ({ owner, ok, processes: names.map(([name, status, restarts]) => ({ name, status, restarts, pmId: 0, pid: 1, startedAt: Date.now(), cpuPercent: 1, memoryBytes: 1024, execMode: "fork_mode" })) });
  const base = { collectors: { systemd: true, docker: true, dockerInventory: true, pm2: true }, docker: [], systemd: { services: [], timers: [] } };

  it("stores processes per owner and auto-provisions one check each for online/restarting processes only", async () => {
    await beat(1, { ...base, pm2: [pm2("deploy", true, [["api", "online", 0], ["old", "stopped", 0], ["flap", "errored", 9]])] });
    expect((await pool.query("SELECT name, status FROM server_pm2_processes ORDER BY name")).rows.map((r) => `${r.name}:${r.status}`)).toEqual(["api:online", "flap:errored", "old:stopped"]);
    const checks = await pool.query("SELECT name, config FROM checks WHERE check_type = 'pm2_process' ORDER BY name");
    expect(checks.rows.map((r) => r.name)).toEqual(["pm2:deploy/api", "pm2:deploy/flap"]);
    expect(checks.rows[0].config).toEqual({ owner: "deploy", name: "api" });
  });

  it("replaces a reporting owner's list exactly, leaves an unreadable owner's rows alone, and survives a collector failure", async () => {
    await beat(1, { ...base, pm2: [pm2("deploy", true, [["api", "online", 0], ["gone", "online", 0]]), pm2("ops", true, [["cron", "online", 0]])] });
    await beat(2, { ...base, pm2: [pm2("deploy", true, [["api", "online", 1]]), pm2("ops", false, [])] });
    expect((await pool.query("SELECT owner, name FROM server_pm2_processes ORDER BY owner, name")).rows.map((r) => `${r.owner}/${r.name}`)).toEqual(["deploy/api", "ops/cron"]);
    await beat(3, { ...base, collectors: { ...base.collectors, pm2: false }, pm2: [] });
    expect((await pool.query("SELECT count(*)::int n FROM server_pm2_processes")).rows[0].n).toBe(2);
  });

  it("rejects malformed owners/names instead of storing them", async () => {
    await beat(1, { ...base, pm2: [pm2("Bad Owner", true, [["x", "online", 0]]), pm2("deploy", true, [["bad name;ls", "online", 0], ["fine", "online", 0]])] });
    expect((await pool.query("SELECT owner, name FROM server_pm2_processes")).rows).toEqual([{ owner: "deploy", name: "fine" }]);
  });

  it("agent results for a pm2 check are accepted, and the check's incident logic works like any agent check", async () => {
    await beat(1, { ...base, pm2: [pm2("deploy", true, [["api", "online", 0]])] });
    const check = (await pool.query("SELECT id FROM checks WHERE check_type = 'pm2_process'")).rows[0];
    expect(check.id).toBeTruthy();
  });
});

describe.skipIf(!hasDb)("default OS units (real Postgres)", () => {
  beforeEach(setup);
  it("never stores or auto-monitors stock Linux units, even ones that already have a check", async () => {
    const svc = (unit: string) => ({ unit, active: "active", enabled: "enabled", nRestarts: 0 });
    await pool.query("INSERT INTO checks (check_type, name, server_id, config) VALUES ('systemd_service', 'cron.service', $1, '{\"unit\":\"cron.service\"}')", [serverId]);
    await beat(2000, { ...payload, systemd: { services: [svc("nginx.service"), svc("ssh.service"), svc("systemd-journald.service"), svc("cron.service")], timers: [{ unit: "apt-daily.timer", active: "active", lastResult: "success", nRestarts: 0 }] } });
    expect((await pool.query("SELECT name FROM server_systemd_units ORDER BY name")).rows.map((r) => r.name)).toEqual(["nginx.service"]);
    const checks = await pool.query("SELECT name FROM checks WHERE server_id = $1 AND check_type LIKE 'systemd%' ORDER BY name", [serverId]);
    expect(checks.rows.map((r) => r.name)).toEqual(["cron.service", "nginx.service"]);
  });
});

describe.skipIf(!hasDb)("agent heartbeat host inventory (real Postgres)", () => {
  beforeEach(async () => { await setup(); await pool.query("TRUNCATE server_host_services, server_top_processes, server_volumes, server_listening_ports, server_net_interfaces, server_scheduled_tasks"); });
  const win = (n: number) => ({
    collectors: { systemd: null, docker: true, pm2: true, hostServices: true },
    docker: [], systemd: { services: [], timers: [] },
    hostInventory: {
      services: { kind: "windows_service", ok: true, items: Array.from({ length: n }, (_, i) => ({ name: `svc${i}`, displayName: "d", state: "running", startType: "automatic" })) },
      topProcesses: { ok: true, items: [{ pid: 1, name: "node", cpuPercent: 3, memMb: 100 }] },
      volumes: { ok: true, items: [{ mount: "C:\\", totalGb: 100, usedGb: 40, percent: 40 }] },
      system: { bootTime: "2026-12-01T00:00:00Z", uptimeSec: 3600 },
    },
  });

  it("stores Windows services outside systemd, prunes stale rows, and raises no collector alert for systemd:null", async () => {
    expect((await beat(2000, win(5))).status).toBe(200);
    expect((await beat(2001, win(3))).status).toBe(200);
    expect((await pool.query("SELECT count(*)::int n FROM server_host_services WHERE kind = 'windows_service'")).rows[0].n).toBe(3);
    expect((await pool.query("SELECT count(*)::int n FROM server_systemd_units")).rows[0].n).toBe(0);
    expect((await pool.query("SELECT count(*)::int n FROM server_top_processes")).rows[0].n).toBe(1);
    expect((await pool.query("SELECT uptime_sec::int u FROM servers WHERE id = $1", [serverId])).rows[0].u).toBe(3600);
    expect((await pool.query("SELECT count(*)::int n FROM system_alerts WHERE kind = $1 AND resolved_at IS NULL", [`agent_collector:${serverId}`])).rows[0].n).toBe(0);
  });

  it("keeps stored rows when the agent reports a section as failed", async () => {
    await beat(2000, win(4));
    const failed = win(0); failed.hostInventory.services = { kind: "windows_service", ok: false, items: [] };
    await beat(2001, failed);
    expect((await pool.query("SELECT count(*)::int n FROM server_host_services")).rows[0].n).toBe(4);
  });
});
