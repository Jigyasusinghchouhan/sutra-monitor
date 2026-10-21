import http from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";
import { encryptSecret } from "../../src/lib/secrets";
import { processNotifications } from "../../apps/worker/src/notifications";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MONITOR_ENCRYPTION_KEY = "a".repeat(64);
process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true"; // the fake webhook listens on loopback

const pool = hasDb ? makePool() : (null as never);
let hook: http.Server; let hookUrl: string; let requests: string[] = [];
const admin = { id: "00000000-0000-4000-8000-0000000000aa", email: "a@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000000bb", email: "v@x", role: "viewer", mustChangePassword: false };

beforeAll(async () => {
  if (!hasDb) return;
  hook = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { requests.push(req.url ?? ""); res.end("ok"); }); });
  await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
  hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}`;
});
afterAll(async () => { hook?.close(); await pool?.end(); });

const MON_WORK = new Date("2026-10-19T04:00:00Z");   // Monday 09:30 IST: inside Mon–Fri 09:00–18:00 IST
const SAT_OFF = new Date("2026-10-24T06:00:00Z");    // Saturday 11:30 IST: outside

async function server(name = "srv") {
  return (await pool.query("INSERT INTO servers (hostname, display_name, status) VALUES ($1, $1, 'active') RETURNING id", [name])).rows[0].id as string;
}
async function schedule(serverId: string, over: Record<string, unknown> = {}) {
  const s = { enabled: true, timezone: "Asia/Kolkata", days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", ...over };
  await pool.query("INSERT INTO server_notification_schedules (server_id, enabled, timezone, days, start_time, end_time) VALUES ($1,$2,$3,$4,$5,$6)", [serverId, s.enabled, s.timezone, s.days, s.start, s.end]);
}
async function configure() {
  await pool.query(`INSERT INTO notification_settings (id, teams_webhook_ciphertext, escalation_teams_webhook_ciphertext, power_automate_url_ciphertext) VALUES (true, $1, $2, $3)
    ON CONFLICT (id) DO UPDATE SET teams_webhook_ciphertext = $1, escalation_teams_webhook_ciphertext = $2, power_automate_url_ciphertext = $3`,
    [encryptSecret(`${hookUrl}/teams`), encryptSecret(`${hookUrl}/escalation`), encryptSecret(`${hookUrl}/pa`)]);
}
async function incident(serverId: string | null) {
  const check = await makeCheck(pool, serverId ? { check_type: "systemd_service", server_id: serverId } : {});
  return (await pool.query("INSERT INTO incidents (check_id, severity, summary, status) VALUES ($1, 'critical', 'it broke', 'open') RETURNING id", [check.id])).rows[0].id as string;
}
let seq = 0;
async function notify(incidentId: string, channel: string, eventType = "failure", message: string | null = null) {
  return (await pool.query("INSERT INTO notifications (incident_id, channel, event_type, message, idempotency_key) VALUES ($1,$2,$3,$4,$5) RETURNING id", [incidentId, channel, eventType, message, `k${++seq}`])).rows[0].id as string;
}
async function run(now: Date) { const c = await pool.connect(); try { await processNotifications(c, now); } finally { c.release(); } }
const row = async (id: string) => (await pool.query("SELECT status, skip_reason, attempts FROM notifications WHERE id = $1", [id])).rows[0];

describe.skipIf(!hasDb)("working hours: the worker (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("TRUNCATE incidents CASCADE"); requests = []; await configure(); });

  it("outside working hours: every alert event on every channel is discarded for good, nothing is sent", async () => {
    const srv = await server(); await schedule(srv);
    const inc = await incident(srv);
    const ids: string[] = [];
    for (const channel of ["teams", "power_automate", "smtp"]) for (const ev of ["failure", "recovery", "reminder", "escalation"]) ids.push(await notify(inc, channel, ev));
    await run(SAT_OFF); await run(SAT_OFF);
    for (const id of ids) { const n = await row(id); expect(n.status).toBe("skipped"); expect(n.skip_reason).toBe("outside_working_hours"); expect(n.attempts).toBe(0); }
    expect(requests).toHaveLength(0);
    // resuming working hours does NOT resend what was discarded
    await run(MON_WORK);
    expect(requests).toHaveLength(0);
    for (const id of ids) expect((await row(id)).status).toBe("skipped");
  });

  it("inside working hours notifications are sent normally", async () => {
    const srv = await server(); await schedule(srv);
    const id = await notify(await incident(srv), "teams");
    await run(MON_WORK);
    expect((await row(id)).status).toBe("sent"); expect(requests).toEqual(["/teams"]);
  });

  it("a disabled schedule, or no schedule, changes nothing", async () => {
    const a = await server("a"); await schedule(a, { enabled: false });
    const b = await server("b");
    const ida = await notify(await incident(a), "teams"), idb = await notify(await incident(b), "teams");
    await run(SAT_OFF);
    expect((await row(ida)).status).toBe("sent"); expect((await row(idb)).status).toBe("sent");
  });

  it("the schedule belongs to one server: another server (and a check with no server) keep sending", async () => {
    const quiet = await server("quiet"); await schedule(quiet);
    const other = await server("other");
    const idq = await notify(await incident(quiet), "teams"), ido = await notify(await incident(other), "teams"), idw = await notify(await incident(null), "teams");
    await run(SAT_OFF);
    expect((await row(idq)).status).toBe("skipped");
    expect((await row(ido)).status).toBe("sent"); expect((await row(idw)).status).toBe("sent");
  });

  it("overnight and timezone schedules are honoured by the worker", async () => {
    const srv = await server(); await schedule(srv, { start: "22:00", end: "07:00", timezone: "Asia/Kolkata" });
    const a = await notify(await incident(srv), "teams"), b = await notify(await incident(srv), "teams");
    await run(new Date("2026-10-23T16:30:00Z"));   // Fri 22:00 IST: inside
    expect((await row(a)).status).toBe("sent");
    await run(new Date("2026-10-20T06:00:00Z"));   // Tue 11:30 IST: outside (b was claimed now)
    expect((await row(b)).status).toBe("sent");    // b was due in the first pass too
    const c = await notify(await incident(srv), "teams");
    await run(new Date("2026-10-20T06:00:00Z"));
    expect((await row(c)).status).toBe("skipped");
  });

  it("an active incident across the boundary: the incident keeps running; only messages outside hours are dropped, and a later in-hours reminder is sent", async () => {
    const srv = await server(); await schedule(srv);
    const inc = await incident(srv);
    const first = await notify(inc, "teams", "failure");
    await run(MON_WORK);                                            // opened during working hours: sent
    expect((await row(first)).status).toBe("sent");
    const night = await notify(inc, "teams", "reminder");
    await run(SAT_OFF);                                            // reminder falls outside hours: discarded
    expect((await row(night)).status).toBe("skipped");
    expect((await pool.query("SELECT status FROM incidents WHERE id = $1", [inc])).rows[0].status).toBe("open"); // incident untouched
    const morning = await notify(inc, "teams", "reminder");
    await run(MON_WORK);                                           // a new alert event inside hours: sent
    expect((await row(morning)).status).toBe("sent");
    expect(requests).toHaveLength(2);
    expect((await row(night)).status).toBe("skipped");              // the discarded one never comes back
  });

  it("exempt: delivery-failure notices and a manual escalation still go out", async () => {
    const srv = await server(); await schedule(srv);
    const inc = await incident(srv);
    const manual = await notify(inc, "teams", "escalation", "manual"), df = await notify(inc, "teams", "delivery_failure");
    await run(SAT_OFF);
    expect((await row(manual)).skip_reason).not.toBe("outside_working_hours");
    expect((await row(df)).skip_reason).not.toBe("outside_working_hours");
    expect((await row(manual)).status).toBe("sent");
  });
});

const put = (id: string, body: unknown) => new NextRequest(`http://x/api/servers/${id}/notification-schedule`, { method: "PUT", body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const GOOD = { enabled: true, timezone: "Asia/Kolkata", days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" };

describe.skipIf(!hasDb)("working hours: the API (real Postgres)", () => {
  beforeEach(async () => {
    await reset(pool);
    await pool.query(`INSERT INTO admins (id, email, password_hash, role) VALUES ($1, 'a@x', 'x', 'admin') ON CONFLICT DO NOTHING`, [admin.id]);
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });
  const auditActions = async (id: string) => (await pool.query("SELECT action, detail FROM audit_log WHERE target_id = $1 AND action LIKE 'notification_schedule.%' ORDER BY id", [id])).rows;

  it("a server with no schedule reports the defaults (disabled, IST)", async () => {
    const { GET } = await import("../../src/app/api/servers/[id]/notification-schedule/route");
    const id = await server();
    const d = (await (await GET(new NextRequest("http://x"), ctx(id))).json()).data;
    expect(d).toMatchObject({ configured: false, paused: false, schedule: { enabled: false, timezone: "Asia/Kolkata", start: "09:00", end: "18:00" } });
  });

  it("create, update, disable and enable are saved and each is audited with before and after", async () => {
    const { PUT, GET } = await import("../../src/app/api/servers/[id]/notification-schedule/route");
    const id = await server();
    expect((await PUT(put(id, GOOD), ctx(id))).status).toBe(200);
    expect((await PUT(put(id, { ...GOOD, start: "10:00", days: [2, 1, 1] }), ctx(id))).status).toBe(200);
    expect((await PUT(put(id, { ...GOOD, enabled: false }), ctx(id))).status).toBe(200);
    expect((await PUT(put(id, GOOD), ctx(id))).status).toBe(200);
    const acts = await auditActions(id);
    expect(acts.map((a) => a.action)).toEqual(["notification_schedule.create", "notification_schedule.update", "notification_schedule.disable", "notification_schedule.enable"]);
    expect(acts[1].detail.before.start).toBe("09:00"); expect(acts[1].detail.after).toMatchObject({ start: "10:00", days: [1, 2] });
    const stored = (await (await GET(new NextRequest("http://x"), ctx(id))).json()).data;
    expect(stored.configured).toBe(true); expect(stored.schedule).toMatchObject({ enabled: true, start: "09:00", end: "18:00", days: [1, 2, 3, 4, 5] });
  });

  it("rejects invalid input and stores nothing", async () => {
    const { PUT } = await import("../../src/app/api/servers/[id]/notification-schedule/route");
    const id = await server();
    for (const bad of [{ ...GOOD, timezone: "Mars/Olympus" }, { ...GOOD, days: [] }, { ...GOOD, days: [9] }, { ...GOOD, start: "25:00" }, { ...GOOD, end: "18:00", start: "18:00" }, { ...GOOD, enabled: "yes" }, null]) {
      expect((await PUT(put(id, bad), ctx(id))).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await pool.query("SELECT count(*)::int n FROM server_notification_schedules")).rows[0].n).toBe(0);
    expect(await auditActions(id)).toHaveLength(0);
  });

  it("unknown or removed servers and bad ids are 404", async () => {
    const { PUT, GET } = await import("../../src/app/api/servers/[id]/notification-schedule/route");
    const gone = await server("gone"); await pool.query("UPDATE servers SET revoked_at = now(), status = 'revoked' WHERE id = $1", [gone]);
    for (const id of ["00000000-0000-4000-8000-000000000000", "not-a-uuid", gone]) {
      expect((await PUT(put(id, GOOD), ctx(id))).status).toBe(404);
      expect((await GET(new NextRequest("http://x"), ctx(id))).status).toBe(404);
    }
  });

  it("only administrators may change it; viewers may read; the TV account and anonymous callers get nothing", async () => {
    const { PUT, GET } = await import("../../src/app/api/servers/[id]/notification-schedule/route");
    const id = await server();
    getCurrentAdmin.mockResolvedValue(viewer);
    expect((await PUT(put(id, GOOD), ctx(id))).status).toBe(403);
    expect((await GET(new NextRequest("http://x"), ctx(id))).status).toBe(200);
    getCurrentAdmin.mockResolvedValue({ ...viewer, role: "tv" });
    expect((await PUT(put(id, GOOD), ctx(id))).status).toBe(403);
    expect((await GET(new NextRequest("http://x"), ctx(id))).status).toBe(403);
    getCurrentAdmin.mockResolvedValue(null);
    expect((await PUT(put(id, GOOD), ctx(id))).status).toBe(401);
    expect((await pool.query("SELECT count(*)::int n FROM server_notification_schedules")).rows[0].n).toBe(0);
  });

  it("the server list tells paused from active, and still reports the real health", async () => {
    const { PUT } = await import("../../src/app/api/servers/[id]/notification-schedule/route");
    const { GET: LIST } = await import("../../src/app/api/servers/route");
    const id = await server();
    // "today" in UTC, so the test needs no clock tricks: one schedule covers every day, the other excludes today.
    const today = new Date().getUTCDay() === 0 ? 7 : new Date().getUTCDay();
    const always = { enabled: true, timezone: "UTC", days: [1, 2, 3, 4, 5, 6, 7], start: "00:00", end: "23:59" };
    await PUT(put(id, { ...always, days: [today === 1 ? 2 : 1] }), ctx(id));
    let s = (await (await LIST()).json()).data.servers.find((x: { id: string }) => x.id === id);
    expect(s.notificationSchedule).toMatchObject({ enabled: true, paused: true });
    expect(s.healthStatus).toBeDefined();
    await PUT(put(id, { ...always, days: [today] }), ctx(id));
    s = (await (await LIST()).json()).data.servers.find((x: { id: string }) => x.id === id);
    expect(s.notificationSchedule.paused).toBe(new Date().getUTCHours() === 23 && new Date().getUTCMinutes() === 59);
    await PUT(put(id, { ...always, enabled: false }), ctx(id));
    s = (await (await LIST()).json()).data.servers.find((x: { id: string }) => x.id === id);
    expect(s.notificationSchedule).toMatchObject({ enabled: false, paused: false });
  });
});
