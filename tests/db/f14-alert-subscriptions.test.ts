import http from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addResults, hasDb, makeCheck, makePool, reset } from "./helpers";
import { encryptSecret } from "../../src/lib/secrets";
import { evaluateIncident, type Check } from "../../apps/worker/src/incidents";
import { fanOutSubscriberNotifications, processSubscriberNotifications } from "../../apps/worker/src/subscriptions";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MONITOR_ENCRYPTION_KEY = "a".repeat(64);
process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true"; // the fake personal webhook listens on loopback

const pool = hasDb ? makePool() : (null as never);
let server: http.Server;
let hookUrl: string;
let requests: Array<{ path: string; body: string }> = [];

beforeAll(async () => {
  if (!hasDb) return;
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => { requests.push({ path: req.url ?? "", body }); res.statusCode = 200; res.end("ok"); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server?.close(); await pool?.end(); });

type Who = { id: string; email: string; role: "admin" | "viewer"; mustChangePassword: boolean };
async function user(email: string, role: "admin" | "viewer"): Promise<Who> {
  const r = await pool.query(
    "INSERT INTO admins (email, password_hash, role) VALUES ($1, 'x:y', $2) ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, is_active = true RETURNING id",
    [email, role],
  );
  return { id: r.rows[0].id as string, email, role, mustChangePassword: false };
}
const put = (body: unknown) => new NextRequest("http://x/api/me/alert-preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const prefs = (over: Record<string, unknown> = {}) => ({
  personalEmail: "me@example.com", serverScope: "all", serverIds: [], minSeverity: "warning", eventTypes: ["failure", "recovery", "escalation"],
  quietStart: null, quietEnd: null, timezone: "UTC", paused: false, ...over,
});

async function withClient<T>(fn: (c: import("pg").PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { return await fn(c); } finally { c.release(); }
}
async function makeServer(name: string) {
  return (await pool.query("INSERT INTO servers (hostname, display_name, status) VALUES ($1, $1, 'active') RETURNING id", [name])).rows[0].id as string;
}
async function subscribe(adminId: string, over: Record<string, unknown> = {}) {
  const v: Record<string, unknown> = {
    personal_email: "me@example.com", webhook: `${hookUrl}/personal`, server_scope: "all", server_ids: [], min_severity: "warning",
    event_types: ["failure", "recovery", "escalation"], quiet_start: null, quiet_end: null, timezone: "UTC", paused: false, ...over,
  };
  await pool.query(
    `INSERT INTO alert_subscriptions (admin_id, personal_email, teams_webhook_ciphertext, server_scope, server_ids, min_severity, event_types, quiet_start, quiet_end, timezone, paused, created_at)
     VALUES ($1, $2, $3, $4, $5::uuid[], $6, $7::text[], $8::time, $9::time, $10, $11, now() - interval '1 minute')`,
    [adminId, v.personal_email, v.webhook ? encryptSecret(v.webhook as string) : null, v.server_scope, v.server_ids, v.min_severity, v.event_types, v.quiet_start, v.quiet_end, v.timezone, v.paused],
  );
}
async function openIncident(opts: { severity?: string; serverId?: string } = {}) {
  const serverId = opts.serverId ?? await makeServer(`host-${Math.random().toString(36).slice(2, 8)}`);
  const check = await makeCheck(pool, { check_type: "systemd_service", name: "nginx.service", severity: opts.severity ?? "critical", server_id: serverId }) as Check;
  await addResults(pool, check.id, ["fail", "fail"]);
  await withClient((c) => evaluateIncident(c, check));
  const incidentId = (await pool.query("SELECT id FROM incidents WHERE check_id = $1", [check.id])).rows[0].id as string;
  return { check, serverId, incidentId };
}
const fanOut = () => withClient((c) => fanOutSubscriberNotifications(c));
const deliver = () => withClient((c) => processSubscriberNotifications(c));
const personalRows = async (subscriberId: string) =>
  (await pool.query("SELECT * FROM notifications WHERE subscriber_id = $1 ORDER BY event_type, channel", [subscriberId])).rows;
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

describe.skipIf(!hasDb)("F14 /api/me/alert-preferences — own row only, validated, no secrets (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("DELETE FROM alert_subscriptions"); getCurrentAdmin.mockReset(); });

  it("unauthenticated -> 401", async () => {
    getCurrentAdmin.mockResolvedValue(null);
    const route = await import("../../src/app/api/me/alert-preferences/route");
    expect((await route.GET()).status).toBe(401);
    expect((await route.PUT(put(prefs()))).status).toBe(401);
  });

  it("a viewer reads defaults, then saves their OWN row (body cannot target another user); webhook never returned; audited", async () => {
    const viewer = await user("f14-viewer@x.com", "viewer");
    const other = await user("f14-other@x.com", "admin");
    const route = await import("../../src/app/api/me/alert-preferences/route");
    getCurrentAdmin.mockResolvedValue(viewer);

    const first = await (await route.GET()).json();
    expect(first.success).toBe(true);
    expect(first.data.preferences).toMatchObject({ hasWebhook: false, updatedAt: null, serverScope: "all" });

    const webhook = "https://hooks.example.com/workflows/abc/triggers/manual?sig=TOPSECRETab12";
    const res = await route.PUT(put({ ...prefs({ quietStart: "22:00", quietEnd: "07:00", timezone: "Asia/Kolkata" }), webhook, adminId: other.id, admin_id: other.id }));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/TOPSECRET|workflows|sig=/);
    const body = JSON.parse(text);
    expect(body.data.preferences).toMatchObject({ personalEmail: "me@example.com", hasWebhook: true, webhookHint: "https://hooks.example.com/…ab12", quietStart: "22:00", quietEnd: "07:00", timezone: "Asia/Kolkata" });

    const rows = await pool.query("SELECT admin_id, teams_webhook_ciphertext FROM alert_subscriptions");
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].admin_id).toBe(viewer.id);                       // keyed by the session, never by the body
    expect(rows.rows[0].teams_webhook_ciphertext).not.toMatch(/TOPSECRET/); // stored encrypted
    expect((await pool.query("SELECT 1 FROM audit_log WHERE actor_id = $1 AND action = 'alert_preferences.update'", [viewer.id])).rowCount).toBeGreaterThanOrEqual(1);
    const audit = await pool.query("SELECT detail::text AS d FROM audit_log WHERE actor_id = $1 AND action = 'alert_preferences.update' ORDER BY id DESC LIMIT 1", [viewer.id]);
    expect(audit.rows[0].d).not.toMatch(/TOPSECRET|me@example\.com/);

    // Blank webhook keeps the saved one; clearWebhook removes it.
    await route.PUT(put(prefs()));
    expect((await (await route.GET()).json()).data.preferences.hasWebhook).toBe(true);
    await route.PUT(put({ ...prefs(), clearWebhook: true }));
    expect((await (await route.GET()).json()).data.preferences).toMatchObject({ hasWebhook: false, webhookHint: null });

    // The other user still has no row, and sees only their own (empty) preferences.
    getCurrentAdmin.mockResolvedValue({ ...other, role: "admin" });
    expect((await (await route.GET()).json()).data.preferences.updatedAt).toBeNull();
  });

  it("rejects invalid input with the envelope (400)", async () => {
    const viewer = await user("f14-viewer@x.com", "viewer");
    const route = await import("../../src/app/api/me/alert-preferences/route");
    getCurrentAdmin.mockResolvedValue(viewer);
    for (const bad of [
      prefs({ personalEmail: "nope" }),
      { ...prefs(), webhook: "http://hooks.example.com/x" },              // https only
      prefs({ serverScope: "selected", serverIds: ["00000000-0000-4000-8000-000000000000"] }), // unknown server
      prefs({ quietStart: "22:00", quietEnd: null }),
      prefs({ timezone: "Nowhere/Land" }),
    ]) {
      const r = await route.PUT(put(bad));
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect((await r.json()).success).toBe(false);
    }
    // SSRF guard (with the private-target escape hatch off): loopback / metadata webhooks are refused.
    delete process.env.MONITOR_ALLOW_PRIVATE_TARGETS;
    try {
      for (const webhook of ["https://127.0.0.1/hook", "https://169.254.169.254/latest/meta-data", "https://localhost/hook"]) {
        expect((await route.PUT(put({ ...prefs(), webhook }))).status, webhook).toBe(400);
      }
    } finally { process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true"; }
    expect((await pool.query("SELECT 1 FROM alert_subscriptions")).rowCount).toBe(0);
  });

  it("admin view lists who subscribes to what, without secrets; viewers are refused", async () => {
    const viewer = await user("f14-viewer@x.com", "viewer");
    const admin = await user("f14-admin@x.com", "admin");
    const serverId = await makeServer("Prod DB");
    await subscribe(viewer.id, { server_scope: "selected", server_ids: [serverId], webhook: "https://hooks.example.com/SECRETPATH" });
    const route = await import("../../src/app/api/alert-subscriptions/route");
    getCurrentAdmin.mockResolvedValue(viewer);
    expect((await route.GET()).status).toBe(403);
    getCurrentAdmin.mockResolvedValue(admin);
    const res = await route.GET();
    const text = await res.text();
    expect(text).not.toMatch(/SECRETPATH|ciphertext/);
    const row = JSON.parse(text).data.subscriptions.find((s: { adminId: string }) => s.adminId === viewer.id);
    expect(row).toMatchObject({ email: "f14-viewer@x.com", hasWebhook: true, serverScope: "selected", serverNames: ["Prod DB"], paused: false });
  });
});

describe.skipIf(!hasDb)("F14 worker fan-out + delivery (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("DELETE FROM alert_subscriptions"); requests = []; });

  it("a matching subscriber gets one row per personal channel, with its own idempotency key; re-running adds nothing", async () => {
    const alice = await user("f14-alice@x.com", "viewer");
    await subscribe(alice.id);
    const { incidentId } = await openIncident();
    expect(await fanOut()).toBe(2);
    const rows = await personalRows(alice.id);
    expect(rows.map((r) => [r.channel, r.event_type, r.status])).toEqual([["email_user", "failure", "pending"], ["teams_user", "failure", "pending"]]);
    expect(rows.map((r) => r.idempotency_key).sort()).toEqual([`email_user:failure:${incidentId}:${alice.id}`, `teams_user:failure:${incidentId}:${alice.id}`]);
    expect(await fanOut()).toBe(0);
    // the team rows are untouched
    expect((await pool.query("SELECT 1 FROM notifications WHERE subscriber_id IS NULL AND channel IN ('teams', 'smtp', 'power_automate')")).rowCount).toBe(3);
  });

  it("paused, wrong severity, unselected event type or out-of-scope server -> no rows", async () => {
    const paused = await user("f14-paused@x.com", "viewer");
    const critOnly = await user("f14-crit@x.com", "viewer");
    const recoveryOnly = await user("f14-rec@x.com", "viewer");
    const otherServer = await user("f14-scope@x.com", "admin");
    const elsewhere = await makeServer("elsewhere");
    await subscribe(paused.id, { paused: true });
    await subscribe(critOnly.id, { min_severity: "critical" });
    await subscribe(recoveryOnly.id, { event_types: ["recovery"] });
    await subscribe(otherServer.id, { server_scope: "selected", server_ids: [elsewhere] });
    await openIncident({ severity: "warning" });
    expect(await fanOut()).toBe(0);
    for (const who of [paused, critOnly, recoveryOnly, otherServer]) expect(await personalRows(who.id), who.email).toHaveLength(0);
  });

  it("selected server in scope -> rows; delivery reuses the Teams sender (Adaptive Card to the personal webhook)", async () => {
    const bob = await user("f14-bob@x.com", "admin");
    const serverId = await makeServer("app-01");
    await subscribe(bob.id, { personal_email: null, server_scope: "selected", server_ids: [serverId] });
    await openIncident({ serverId });
    expect(await fanOut()).toBe(1);
    await deliver();
    const [row] = await personalRows(bob.id);
    expect(row).toMatchObject({ channel: "teams_user", status: "sent", attempts: 1 });
    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe("/personal");
    expect(JSON.parse(requests[0].body).type).toBe("AdaptiveCard");
  });

  it("quiet hours hold the row PENDING (never skipped) until they end; then it is delivered; recovery follows only where the failure was announced", async () => {
    const carol = await user("f14-carol@x.com", "viewer");
    const now = Date.now();
    await subscribe(carol.id, { quiet_start: hhmm(now - 3_600_000), quiet_end: hhmm(now + 3_600_000), timezone: "UTC" });
    const { check } = await openIncident();
    expect(await fanOut()).toBe(2);
    for (const r of await personalRows(carol.id)) {
      expect(r.status).toBe("pending");
      expect(new Date(r.next_attempt_at).getTime()).toBeGreaterThan(now + 30 * 60_000); // held until the quiet window ends (~1h)
    }

    // Due early (e.g. clock/prefs edge): still quiet at claim time -> handed back as pending, the attempt is not counted.
    await pool.query("UPDATE notifications SET next_attempt_at = now() WHERE subscriber_id = $1", [carol.id]);
    await deliver();
    const held = (await personalRows(carol.id)).find((r) => r.channel === "teams_user");
    expect(held).toMatchObject({ status: "pending", attempts: 0, skip_reason: null });
    expect(new Date(held.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
    expect(requests).toHaveLength(0);

    // Quiet hours over: the webhook row goes out; the email row is skipped (no team SMTP server configured).
    await pool.query("UPDATE alert_subscriptions SET quiet_start = NULL, quiet_end = NULL WHERE admin_id = $1", [carol.id]);
    await pool.query("UPDATE notifications SET next_attempt_at = now() WHERE subscriber_id = $1", [carol.id]);
    await deliver();
    let rows = await personalRows(carol.id);
    expect(rows.find((r) => r.channel === "teams_user")?.status).toBe("sent");
    expect(rows.find((r) => r.channel === "email_user")).toMatchObject({ status: "skipped", skip_reason: "channel_not_configured: SMTP settings incomplete" });
    expect(requests).toHaveLength(1);

    // Recovery: queued for the channel that announced the failure (teams_user), not for the one that never did (email_user).
    await addResults(pool, check.id, ["ok"]);
    await withClient((c) => evaluateIncident(c, check));
    expect(await fanOut()).toBe(1);
    rows = await personalRows(carol.id);
    expect(rows.filter((r) => r.event_type === "recovery").map((r) => r.channel)).toEqual(["teams_user"]);
    await deliver();
    expect(requests).toHaveLength(2);
  });

  it("a failure held by quiet hours is skipped (not sent) if the incident recovered meanwhile, and gets no recovery notice", async () => {
    const dave = await user("f14-dave@x.com", "viewer");
    const now = Date.now();
    await subscribe(dave.id, { personal_email: null, quiet_start: hhmm(now - 3_600_000), quiet_end: hhmm(now + 3_600_000) });
    const { check } = await openIncident();
    await fanOut();
    await addResults(pool, check.id, ["ok"]);
    await withClient((c) => evaluateIncident(c, check));
    expect(await fanOut()).toBe(0); // failure was never announced to Dave -> no "Recovery"
    await pool.query("UPDATE alert_subscriptions SET quiet_start = NULL, quiet_end = NULL WHERE admin_id = $1", [dave.id]);
    await pool.query("UPDATE notifications SET next_attempt_at = now() WHERE subscriber_id = $1", [dave.id]);
    await deliver();
    expect((await personalRows(dave.id)).map((r) => [r.event_type, r.status, r.skip_reason])).toEqual([["failure", "skipped", "incident_resolved_before_delivery"]]);
    expect(requests).toHaveLength(0);
  });

  it("F04 snooze holds personal failure/automatic-escalation rows (not claimed, not skipped, no attempt); manual escalations and recoveries still go out", async () => {
    const frank = await user("f14-frank@x.com", "viewer");
    await subscribe(frank.id, { personal_email: null });
    const { check, incidentId } = await openIncident();
    expect(await fanOut()).toBe(1); // teams_user failure
    await pool.query("UPDATE checks SET snoozed_until = now() + interval '1 hour' WHERE id = $1", [check.id]);

    // An automatic escalation (message NULL) and a manual one (message 'manual', as the escalate route writes it).
    await pool.query(
      `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, message)
       VALUES ($1, 'teams', 'escalation', $2, NULL), ($1, 'teams', 'escalation', $3, 'manual')`,
      [incidentId, `teams:escalation:auto-f14-${incidentId}`, `teams:escalation:${incidentId}`],
    );
    expect(await fanOut()).toBe(2); // the fan-out itself is not gated by the snooze: holding happens at claim time
    // A recovery row that is due while the check is snoozed (inserted directly: recoveries are never held).
    await pool.query(
      `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, subscriber_id) VALUES ($1, 'teams_user', 'recovery', $2, $3)`,
      [incidentId, `teams_user:recovery:${incidentId}:${frank.id}`, frank.id],
    );

    await deliver();
    let rows = await personalRows(frank.id);
    const failure = rows.find((r) => r.event_type === "failure");
    const auto = rows.find((r) => r.event_type === "escalation" && r.message === null);
    const manual = rows.find((r) => r.event_type === "escalation" && r.message === "manual");
    const recovery = rows.find((r) => r.event_type === "recovery");
    for (const held of [failure, auto]) expect(held).toMatchObject({ status: "pending", attempts: 0, skip_reason: null, lease_until: null });
    expect(manual).toMatchObject({ status: "sent", attempts: 1 });
    expect(recovery).toMatchObject({ status: "sent", attempts: 1 });
    expect(requests).toHaveLength(2);

    // Snooze over: the held rows go out on the next pass (the incident is still open).
    await pool.query("UPDATE checks SET snoozed_until = now() - interval '1 second' WHERE id = $1", [check.id]);
    await deliver();
    rows = await personalRows(frank.id);
    expect(rows.find((r) => r.event_type === "failure")).toMatchObject({ status: "sent", attempts: 1 });
    expect(rows.find((r) => r.event_type === "escalation" && r.message === null)).toMatchObject({ status: "sent", attempts: 1 });
    expect(requests).toHaveLength(4);
  });

  it("pausing after a row was queued skips it at delivery", async () => {
    const erin = await user("f14-erin@x.com", "viewer");
    await subscribe(erin.id, { personal_email: null });
    await openIncident();
    await fanOut();
    await pool.query("UPDATE alert_subscriptions SET paused = true WHERE admin_id = $1", [erin.id]);
    await deliver();
    expect((await personalRows(erin.id))[0]).toMatchObject({ status: "skipped", skip_reason: "subscriber_paused" });
    expect(requests).toHaveLength(0);
  });
});
