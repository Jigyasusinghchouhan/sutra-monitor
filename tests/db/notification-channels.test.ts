import http from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";
import { encryptSecret } from "../../src/lib/secrets";
import { processNotifications } from "../../apps/worker/src/notifications";
import { queueEscalations, queueReminders } from "../../apps/worker/src/incidents";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MONITOR_ENCRYPTION_KEY = "a".repeat(64);
process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true";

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

async function settings(flags: { pa?: boolean; esc?: boolean }) {
  await pool.query(`INSERT INTO notification_settings (id, teams_webhook_ciphertext, escalation_teams_webhook_ciphertext, power_automate_url_ciphertext, power_automate_enabled, escalation_enabled)
    VALUES (true, $1, $2, $3, $4, $5) ON CONFLICT (id) DO UPDATE SET teams_webhook_ciphertext = $1, escalation_teams_webhook_ciphertext = $2, power_automate_url_ciphertext = $3, power_automate_enabled = $4, escalation_enabled = $5`,
    [encryptSecret(`${hookUrl}/teams`), encryptSecret(`${hookUrl}/escalation`), encryptSecret(`${hookUrl}/pa`), flags.pa ?? true, flags.esc ?? true]);
}
async function openIncident(ageMinutes = 60) {
  const check = await makeCheck(pool);
  const r = await pool.query("INSERT INTO incidents (check_id, severity, summary, status, opened_at) VALUES ($1, 'critical', 'it broke', 'open', now() - ($2 || ' minutes')::interval) RETURNING id", [check.id, String(ageMinutes)]);
  return r.rows[0].id as string;
}
const channels = async (incidentId: string, event: string) => (await pool.query("SELECT channel FROM notifications WHERE incident_id = $1 AND event_type = $2 ORDER BY channel", [incidentId, event])).rows.map((r) => r.channel);
async function inTx<T>(fn: (c: import("pg").PoolClient) => Promise<T>) { const c = await pool.connect(); try { return await fn(c); } finally { c.release(); } }

describe.skipIf(!hasDb)("channel switches: worker (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("TRUNCATE incidents CASCADE"); requests = []; });

  it("with Power Automate off, reminders go to Teams and e-mail only; with it on, to all three", async () => {
    await settings({ pa: false });
    const inc = await openIncident();
    await inTx((c) => queueReminders(c, 5));
    expect(await channels(inc, "reminder")).toEqual(["smtp", "teams"]);
    await pool.query("DELETE FROM notifications"); await settings({ pa: true });
    await inTx((c) => queueReminders(c, 5));
    expect(await channels(inc, "reminder")).toEqual(["power_automate", "smtp", "teams"]);
  });

  it("with Escalation off nothing is escalated; with it on, an unacknowledged incident is", async () => {
    await settings({ esc: false });
    const inc = await openIncident(60);
    await inTx((c) => queueEscalations(c, 15));
    expect(await channels(inc, "escalation")).toEqual([]);
    await settings({ esc: true });
    await inTx((c) => queueEscalations(c, 15));
    expect(await channels(inc, "escalation")).toEqual(["teams"]);
  });

  it("already-queued Power Automate and escalation rows are discarded as 'channel_disabled' (no request, no retry); Teams still sends", async () => {
    await settings({ pa: false, esc: false });
    const inc = await openIncident();
    const mk = async (channel: string, ev: string) => (await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key) VALUES ($1,$2,$3,$4) RETURNING id", [inc, channel, ev, `${channel}:${ev}`])).rows[0].id as string;
    const pa = await mk("power_automate", "failure"), esc = await mk("teams", "escalation"), teams = await mk("teams", "failure");
    await inTx((c) => processNotifications(c)); await inTx((c) => processNotifications(c));
    const row = async (id: string) => (await pool.query("SELECT status, skip_reason, attempts FROM notifications WHERE id = $1", [id])).rows[0];
    expect(await row(pa)).toMatchObject({ status: "skipped", skip_reason: "channel_disabled", attempts: 0 });
    expect(await row(esc)).toMatchObject({ status: "skipped", skip_reason: "channel_disabled", attempts: 0 });
    expect((await row(teams)).status).toBe("sent");
    expect(requests).toEqual(["/teams"]);
  });

  it("switching a channel back on sends normally again", async () => {
    await settings({ pa: true });
    const inc = await openIncident();
    const id = (await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key) VALUES ($1,'power_automate','failure','pa1') RETURNING id", [inc])).rows[0].id;
    await inTx((c) => processNotifications(c));
    expect((await pool.query("SELECT status FROM notifications WHERE id = $1", [id])).rows[0].status).toBe("sent");
    expect(requests).toEqual(["/pa"]);
  });
});

describe.skipIf(!hasDb)("channel switches: settings API (real Postgres)", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE notification_settings");
    await pool.query(`INSERT INTO admins (id, email, password_hash, role) VALUES ($1, 'a@x', 'x', 'admin') ON CONFLICT DO NOTHING`, [admin.id]);
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });
  const put = (body: unknown) => new NextRequest("http://x/api/notifications/settings", { method: "PUT", body: JSON.stringify(body) });

  it("defaults to on, can be switched off and on, and a save that does not mention the switches leaves them alone", async () => {
    const { GET, PUT } = await import("../../src/app/api/notifications/settings/route");
    expect((await (await GET()).json()).settings).toMatchObject({ powerAutomateEnabled: true, escalationEnabled: true });
    expect((await (await PUT(put({ powerAutomateEnabled: false, escalationEnabled: false }))).json()).settings).toMatchObject({ powerAutomateEnabled: false, escalationEnabled: false });
    await PUT(put({ smtpFrom: "alerts@example.com" }));   // an older client: no switches in the body
    expect((await (await GET()).json()).settings).toMatchObject({ powerAutomateEnabled: false, escalationEnabled: false, smtpFrom: "alerts@example.com" });
    await PUT(put({ powerAutomateEnabled: true }));
    expect((await (await GET()).json()).settings).toMatchObject({ powerAutomateEnabled: true, escalationEnabled: false });
  });

  it("the stored URLs survive switching off and on (nothing to re-enter)", async () => {
    const { GET, PUT } = await import("../../src/app/api/notifications/settings/route");
    await pool.query("INSERT INTO notification_settings (id, power_automate_url_ciphertext) VALUES (true, 'cipher')");
    await PUT(put({ powerAutomateEnabled: false }));
    expect((await (await GET()).json()).settings.powerAutomateConfigured).toBe(true);
    expect((await pool.query("SELECT power_automate_url_ciphertext AS c FROM notification_settings")).rows[0].c).toBe("cipher");
  });

  it("only administrators can change the switches", async () => {
    const { PUT } = await import("../../src/app/api/notifications/settings/route");
    getCurrentAdmin.mockResolvedValue(viewer);
    expect((await PUT(put({ escalationEnabled: false }))).status).toBe(403);
    getCurrentAdmin.mockResolvedValue(null);
    expect((await PUT(put({ escalationEnabled: false }))).status).toBe(401);
  });
});
