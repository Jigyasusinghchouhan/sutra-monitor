import http from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addResults, hasDb, makeCheck, makePool, reset } from "./helpers";
import { encryptSecret } from "../../src/lib/secrets";
import { evaluateIncident, queueEscalations, queueReminders, type Check } from "../../apps/worker/src/incidents";
import { processNotifications } from "../../apps/worker/src/notifications";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MONITOR_ENCRYPTION_KEY = "a".repeat(64);
process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true"; // the fake webhook listens on loopback

const pool = hasDb ? makePool() : (null as never);
let hook: http.Server; let url = ""; let hits: string[] = [];
beforeAll(async () => {
  if (!hasDb) return;
  hook = http.createServer((q, r) => { hits.push(q.url ?? ""); q.resume(); q.on("end", () => r.end("ok")); });
  await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(hook.address() as AddressInfo).port}`;
});
afterAll(async () => { hook?.close(); await pool?.end(); });

const cfg = () => pool.query(
  `INSERT INTO notification_settings (id, teams_webhook_ciphertext, escalation_teams_webhook_ciphertext) VALUES (true, $1, $2)
   ON CONFLICT (id) DO UPDATE SET teams_webhook_ciphertext = $1, escalation_teams_webhook_ciphertext = $2`,
  [encryptSecret(`${url}/teams`), encryptSecret(`${url}/esc`)],
);
const runNotifications = async () => { const c = await pool.connect(); try { await processNotifications(c); } finally { c.release(); } };
const evaluate = async (check: Check) => { const c = await pool.connect(); try { await evaluateIncident(c, check); } finally { c.release(); } };
const snooze = (checkId: string, interval: string) => pool.query(`UPDATE checks SET snoozed_until = now() + $2::interval WHERE id = $1`, [checkId, interval]);
const VIEWER = { id: "00000000-0000-0000-0000-00000000000v", email: "v@x", role: "viewer", mustChangePassword: false };

async function makeAdmin() {
  const admin = await pool.query("INSERT INTO admins (email, password_hash) VALUES ('f04-snooze@x.com', 'x:y') ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id");
  return { id: admin.rows[0].id as string, email: "f04-snooze@x.com", role: "admin", mustChangePassword: false };
}
async function route() { return import("../../src/app/api/checks/[id]/snooze/route"); }
const post = (body: unknown) => new NextRequest("http://x", { method: "POST", headers: { "content-type": "application/json", origin: "http://x" }, body: JSON.stringify(body) });
const del = () => new NextRequest("http://x", { method: "DELETE", headers: { origin: "http://x" } });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!hasDb)("F04 snooze API (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); getCurrentAdmin.mockReset(); });

  it("401 when signed out, 403 for a viewer — and nothing changes", async () => {
    const check = await makeCheck(pool);
    const { POST, DELETE } = await route();
    getCurrentAdmin.mockResolvedValue(null);
    expect((await POST(post({ minutes: 15 }), params(check.id))).status).toBe(401);
    getCurrentAdmin.mockResolvedValue(VIEWER);
    expect((await POST(post({ minutes: 15 }), params(check.id))).status).toBe(403);
    expect((await DELETE(del(), params(check.id))).status).toBe(403);
    expect((await pool.query("SELECT snoozed_until FROM checks WHERE id = $1", [check.id])).rows[0].snoozed_until).toBeNull();
  });

  it("validates the id and the duration", async () => {
    getCurrentAdmin.mockResolvedValue(await makeAdmin());
    const check = await makeCheck(pool);
    const { POST } = await route();
    expect((await POST(post({ minutes: 15 }), params("not-a-uuid"))).status).toBe(404);
    expect((await POST(post({ minutes: 15 }), params("00000000-0000-0000-0000-000000000000"))).status).toBe(404);
    for (const minutes of [0, 5, 30, "15", -15, 100000, null]) expect((await POST(post({ minutes }), params(check.id))).status, String(minutes)).toBe(400);
    expect((await POST(new NextRequest("http://x", { method: "POST", body: "{" }), params(check.id))).status).toBe(400);
  });

  it("POST snoozes for the chosen minutes, records who, returns the envelope, and audits check.snooze; DELETE unsnoozes and audits check.unsnooze", async () => {
    const admin = await makeAdmin();
    getCurrentAdmin.mockResolvedValue(admin);
    const check = await makeCheck(pool);
    const { POST, DELETE } = await route();

    const res = await POST(post({ minutes: 60 }), params(check.id));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.checkId).toBe(check.id);
    const until = Date.parse(body.data.snoozedUntil);
    expect(until - Date.now()).toBeGreaterThan(58 * 60_000);
    expect(until - Date.now()).toBeLessThan(61 * 60_000);
    const row = (await pool.query("SELECT snoozed_until, snoozed_by FROM checks WHERE id = $1", [check.id])).rows[0];
    expect(row.snoozed_by).toBe(admin.id);
    expect(new Date(row.snoozed_until).toISOString()).toBe(body.data.snoozedUntil);
    const snoozeAudit = await pool.query("SELECT actor_id, detail FROM audit_log WHERE target_id = $1 AND action = 'check.snooze'", [check.id]);
    expect(snoozeAudit.rowCount).toBe(1);
    expect(snoozeAudit.rows[0].actor_id).toBe(admin.id);
    expect(snoozeAudit.rows[0].detail.minutes).toBe(60);

    const off = await DELETE(del(), params(check.id));
    expect(off.status).toBe(200);
    expect((await off.json()).data.snoozedUntil).toBeNull();
    const after = (await pool.query("SELECT snoozed_until, snoozed_by FROM checks WHERE id = $1", [check.id])).rows[0];
    expect(after).toEqual({ snoozed_until: null, snoozed_by: null });
    expect((await pool.query("SELECT 1 FROM audit_log WHERE target_id = $1 AND action = 'check.unsnooze'", [check.id])).rowCount).toBe(1);
  });

  it("the read paths expose snoozedUntil (server checks + incidents)", async () => {
    getCurrentAdmin.mockResolvedValue(await makeAdmin());
    const server = (await pool.query("INSERT INTO servers (hostname, display_name, status) VALUES ('h', 'S', 'active') RETURNING id")).rows[0].id as string;
    const check = await makeCheck(pool, { check_type: "systemd_service", name: "nginx", server_id: server });
    await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 'x')", [check.id]);
    await snooze(check.id, "4 hours");
    const { GET: checksGet } = await import("../../src/app/api/servers/[id]/checks/route");
    const checks = await (await checksGet(new NextRequest("http://x"), params(server))).json();
    expect(checks.data.checks.find((c: { id: string }) => c.id === check.id).snoozedUntil).toBeTruthy();
    const { fetchIncidents } = await import("../../src/lib/incident-list");
    const incidents = await fetchIncidents({ status: "open" });
    expect(incidents[0].snoozedUntil).toBeTruthy();
  });
});

describe.skipIf(!hasDb)("F04 snooze in the worker (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); hits = []; });

  it("results are still collected, but no NEW incident opens while snoozed; it opens on the first evaluation after expiry", async () => {
    const check = await makeCheck(pool);
    await snooze(check.id, "1 hour");
    await addResults(pool, check.id, ["fail", "fail", "fail"]);
    await evaluate(check);
    expect((await pool.query("SELECT 1 FROM incidents")).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM notifications")).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM check_results WHERE check_id = $1", [check.id])).rowCount).toBe(3);

    await pool.query("UPDATE checks SET snoozed_until = now() - interval '1 second' WHERE id = $1", [check.id]); // expired, never cleaned up
    await evaluate(check);
    expect((await pool.query("SELECT status FROM incidents")).rows).toEqual([{ status: "open" }]);
    expect((await pool.query("SELECT 1 FROM notifications WHERE event_type = 'failure'")).rowCount).toBe(4);
  });

  it("an open incident still auto-resolves while snoozed, and its recovery notice is sent", async () => {
    await cfg();
    const check = await makeCheck(pool);
    await addResults(pool, check.id, ["fail", "fail"]);
    await evaluate(check);
    await pool.query("UPDATE notifications SET status = 'sent', sent_at = now() WHERE event_type = 'failure' AND channel = 'teams'"); // Teams announced it
    await pool.query("DELETE FROM notifications WHERE event_type = 'failure' AND channel <> 'teams' AND channel <> 'dashboard'");
    await snooze(check.id, "1 hour");
    await addResults(pool, check.id, ["ok"]);
    await pool.query("UPDATE check_results SET received_at = now() WHERE status = 'ok'");
    await evaluate(check);
    expect((await pool.query("SELECT status, auto_resolved FROM incidents")).rows).toEqual([{ status: "resolved", auto_resolved: true }]);
    await runNotifications();
    const rec = await pool.query("SELECT status FROM notifications WHERE event_type = 'recovery' AND channel = 'teams'");
    expect(rec.rows).toEqual([{ status: "sent" }]);
    expect(hits).toEqual(["/teams"]);
  });

  it("failure / reminder / escalation notifications of a snoozed check are held (left pending, no attempt counted), then go out after expiry", async () => {
    await cfg();
    const check = await makeCheck(pool);
    const inc = (await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 'x') RETURNING id", [check.id])).rows[0].id as string;
    for (const ev of ["failure", "reminder", "escalation"]) {
      await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key) VALUES ($1, 'teams', $2, $3)", [inc, ev, `teams:${ev}:${inc}`]);
    }
    await snooze(check.id, "1 hour");
    await runNotifications();
    expect(hits).toEqual([]);
    const held = await pool.query("SELECT event_type, status, attempts FROM notifications WHERE incident_id = $1 ORDER BY event_type", [inc]);
    expect(held.rows).toEqual([
      { event_type: "escalation", status: "pending", attempts: 0 },
      { event_type: "failure", status: "pending", attempts: 0 },
      { event_type: "reminder", status: "pending", attempts: 0 },
    ]);

    await pool.query("UPDATE checks SET snoozed_until = now() - interval '1 second' WHERE id = $1", [check.id]);
    await runNotifications();
    expect((await pool.query("SELECT status FROM notifications WHERE incident_id = $1 AND status <> 'sent'", [inc])).rowCount).toBe(0);
    expect(hits.length).toBeGreaterThan(0);
  });

  it("a manual escalation (explicit human request) is not held by a snooze", async () => {
    await cfg();
    const check = await makeCheck(pool);
    const inc = (await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 'x') RETURNING id", [check.id])).rows[0].id as string;
    await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, message) VALUES ($1, 'teams', 'escalation', $2, 'manual')", [inc, `teams:escalation:${inc}`]);
    await snooze(check.id, "1 hour");
    await runNotifications();
    expect(hits).toEqual(["/esc"]);
  });

  it("snoozing a check with an open incident pauses its reminders and escalation; both resume after expiry", async () => {
    const check = await makeCheck(pool);
    await pool.query("INSERT INTO incidents (check_id, severity, summary, opened_at) VALUES ($1, 'critical', 'x', now() - interval '2 hours')", [check.id]);
    await snooze(check.id, "1 hour");
    const c = await pool.connect();
    try {
      await queueReminders(c, 30);
      await queueEscalations(c, 15);
      expect((await pool.query("SELECT 1 FROM notifications")).rowCount).toBe(0);
      await pool.query("UPDATE checks SET snoozed_until = now() - interval '1 second' WHERE id = $1", [check.id]);
      await queueReminders(c, 30);
      await queueEscalations(c, 15);
    } finally { c.release(); }
    expect((await pool.query("SELECT 1 FROM notifications WHERE event_type = 'reminder'")).rowCount).toBe(3);
    expect((await pool.query("SELECT 1 FROM notifications WHERE event_type = 'escalation'")).rowCount).toBe(1);
  });
});
