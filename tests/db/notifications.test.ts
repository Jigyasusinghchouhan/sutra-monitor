import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";
import { encryptSecret } from "../../src/lib/secrets";
import { processNotifications } from "../../apps/worker/src/notifications";

process.env.MONITOR_ENCRYPTION_KEY = "a".repeat(64);
process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true"; // the fake webhook listens on loopback

const pool = hasDb ? makePool() : (null as never);
let server: http.Server;
let hookUrl: string;
let requests: Array<{ path: string; body: string }> = [];
let respondWith = 200;

beforeAll(async () => {
  if (!hasDb) return;
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => { requests.push({ path: req.url ?? "", body }); res.statusCode = respondWith; res.end("ok"); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server?.close(); await pool?.end(); });

async function configure(opts: { teams?: boolean; escalation?: boolean; powerAutomate?: boolean }) {
  await pool.query(
    `INSERT INTO notification_settings (id, teams_webhook_ciphertext, escalation_teams_webhook_ciphertext, power_automate_url_ciphertext)
     VALUES (true, $1, $2, $3) ON CONFLICT (id) DO UPDATE SET teams_webhook_ciphertext = $1, escalation_teams_webhook_ciphertext = $2, power_automate_url_ciphertext = $3`,
    [opts.teams ? encryptSecret(`${hookUrl}/teams`) : null, opts.escalation ? encryptSecret(`${hookUrl}/escalation`) : null, opts.powerAutomate ? encryptSecret(`${hookUrl}/pa`) : null],
  );
}

async function makeIncident(checkOverrides: Record<string, unknown> = {}, status = "open") {
  const check = await makeCheck(pool, checkOverrides);
  const inc = await pool.query("INSERT INTO incidents (check_id, severity, summary, status) VALUES ($1, 'critical', 'it broke', $2) RETURNING id", [check.id, status]);
  return inc.rows[0].id as string;
}
async function notify(incidentId: string, channel: string, eventType = "failure", extra = "") {
  const r = await pool.query(`INSERT INTO notifications (incident_id, channel, event_type, idempotency_key) VALUES ($1, $2, $3, $4) RETURNING id`, [incidentId, channel, eventType, `${channel}:${eventType}:${incidentId}${extra}`]);
  return r.rows[0].id as string;
}
async function run() { const c = await pool.connect(); try { await processNotifications(c); } finally { c.release(); } }
const row = async (id: string) => (await pool.query("SELECT * FROM notifications WHERE id = $1", [id])).rows[0];

describe.skipIf(!hasDb)("notification delivery (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); requests = []; respondWith = 200; });

  it("delivers and records sent", async () => {
    await configure({ teams: true });
    const id = await notify(await makeIncident(), "teams");
    await run();
    const n = await row(id);
    expect(n.status).toBe("sent"); expect(n.sent_at).not.toBeNull(); expect(n.attempts).toBe(1);
    expect(requests).toHaveLength(1); expect(requests[0].path).toBe("/teams");
    expect(JSON.parse(requests[0].body).type).toBe("AdaptiveCard");
  });

  it("skips an unconfigured channel with a recorded reason — not a failure, not retried", async () => {
    await configure({});
    const id = await notify(await makeIncident(), "teams");
    await run(); await run();
    const n = await row(id);
    expect(n.status).toBe("skipped"); expect(n.skip_reason).toMatch(/channel_not_configured/);
    expect(requests).toHaveLength(0);
    expect((await pool.query("SELECT 1 FROM system_alerts")).rowCount).toBe(0);
  });

  it("failed delivery -> retrying with backoff, then exhausted (never silently dropped) with an alert + alternate-channel notice", async () => {
    await configure({ teams: true, powerAutomate: true });
    const incident = await makeIncident();
    const id = await notify(incident, "teams");
    await pool.query("UPDATE notifications SET max_attempts = 2 WHERE id = $1", [id]);
    respondWith = 500;
    await run();
    let n = await row(id);
    expect(n.status).toBe("retrying"); expect(n.error_detail).toMatch(/Teams returned 500/);
    expect(new Date(n.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
    await run(); // not due yet: no second attempt
    expect((await row(id)).attempts).toBe(1);

    await pool.query("UPDATE notifications SET next_attempt_at = now() WHERE id = $1", [id]);
    await run();
    n = await row(id);
    expect(n.status).toBe("exhausted"); expect(n.attempts).toBe(2);
    expect((await pool.query("SELECT 1 FROM system_alerts WHERE kind = 'notifications_exhausted' AND resolved_at IS NULL")).rowCount).toBe(1);
    const notice = await pool.query("SELECT channel, message FROM notifications WHERE event_type = 'delivery_failure'");
    expect(notice.rows).toHaveLength(1); expect(notice.rows[0].channel).toBe("power_automate"); expect(notice.rows[0].message).toMatch(/could not be delivered via teams/);
  });

  it("manual retry of an exhausted notification delivers it and clears the system alert", async () => {
    await configure({ teams: true });
    const id = await notify(await makeIncident(), "teams");
    await pool.query("UPDATE notifications SET max_attempts = 1 WHERE id = $1", [id]);
    respondWith = 500; await run();
    expect((await row(id)).status).toBe("exhausted");
    respondWith = 200;
    await pool.query("UPDATE notifications SET status = 'pending', attempts = 0, next_attempt_at = now() WHERE id = $1", [id]);
    await run();
    expect((await row(id)).status).toBe("sent");
    expect((await pool.query("SELECT 1 FROM system_alerts WHERE resolved_at IS NULL")).rowCount).toBe(0);
  });

  it("escalated_at is set only when the escalation is really delivered", async () => {
    const incident = await makeIncident();
    await configure({ teams: true }); // no escalation webhook
    const id = await notify(incident, "teams", "escalation");
    await run();
    expect((await row(id)).status).toBe("skipped");
    expect((await pool.query("SELECT escalated_at FROM incidents WHERE id = $1", [incident])).rows[0].escalated_at).toBeNull();

    await configure({ teams: true, escalation: true });
    await pool.query("UPDATE notifications SET status = 'pending', next_attempt_at = now() WHERE id = $1", [id]);
    respondWith = 500; await run();
    expect((await pool.query("SELECT escalated_at FROM incidents WHERE id = $1", [incident])).rows[0].escalated_at).toBeNull();
    respondWith = 200;
    await pool.query("UPDATE notifications SET next_attempt_at = now() WHERE id = $1", [id]);
    await run();
    expect(requests.at(-1)?.path).toBe("/escalation");
    expect((await pool.query("SELECT escalated_at FROM incidents WHERE id = $1", [incident])).rows[0].escalated_at).not.toBeNull();
  });

  it("recovers a notification abandoned in 'sending' by a crashed worker, once the lease expires", async () => {
    await configure({ teams: true });
    const id = await notify(await makeIncident(), "teams");
    await pool.query("UPDATE notifications SET status = 'sending', attempts = 1, lease_until = now() + interval '1 minute' WHERE id = $1", [id]);
    await run();
    expect(requests).toHaveLength(0); // lease still valid: another worker owns it
    await pool.query("UPDATE notifications SET lease_until = now() - interval '1 second' WHERE id = $1", [id]);
    await run();
    expect((await row(id)).status).toBe("sent"); expect(requests).toHaveLength(1);
  });

  it("an abandoned notification that already used all attempts is exhausted, not looped forever", async () => {
    await configure({ teams: true });
    const id = await notify(await makeIncident(), "teams");
    await pool.query("UPDATE notifications SET status = 'sending', attempts = max_attempts, lease_until = now() - interval '1 second' WHERE id = $1", [id]);
    await run();
    expect((await row(id)).status).toBe("exhausted"); expect(requests).toHaveLength(0);
  });

  it("concurrent workers never deliver the same notification twice", async () => {
    await configure({ teams: true });
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await notify(await makeIncident({ name: `c${i}` }), "teams", "recovery"));
    await Promise.all([run(), run(), run(), run()]);
    await run(); await run();
    expect(requests).toHaveLength(12);
    const statuses = await pool.query("SELECT DISTINCT status FROM notifications");
    expect(statuses.rows.map((r) => r.status)).toEqual(["sent"]);
  });

  it("skips failure notices for an incident that already recovered", async () => {
    await configure({ teams: true });
    const id = await notify(await makeIncident({}, "resolved"), "teams", "failure");
    await run();
    expect((await row(id)).skip_reason).toBe("incident_resolved_before_delivery"); expect(requests).toHaveLength(0);
  });

  it("groups same-server Teams failures into one capped card and marks all sent", async () => {
    await configure({ teams: true });
    const s = await pool.query("INSERT INTO servers (hostname, display_name, status) VALUES ('h', 'Big Host', 'active') RETURNING id");
    for (let i = 0; i < 18; i++) await notify(await makeIncident({ name: `svc-${i}`, server_id: s.rows[0].id, check_type: "systemd_service" }), "teams");
    await run(); await run();
    expect(requests).toHaveLength(1);
    const card = JSON.parse(requests[0].body);
    const facts = card.body.find((b: { type: string }) => b.type === "FactSet").facts;
    expect(facts.length).toBe(16); expect(facts.at(-1).value).toBe("and 3 more");
    expect((await pool.query("SELECT DISTINCT status FROM notifications")).rows).toEqual([{ status: "sent" }]);
  });

  it("refuses to post to a blocked (private) webhook target when policy forbids it", async () => {
    await configure({ teams: true });
    process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "false";
    try {
      const id = await notify(await makeIncident(), "teams");
      await run();
      expect((await row(id)).status).toBe("retrying");
      expect((await row(id)).error_detail).toMatch(/not allowed|blocked|must be https/i);
      expect(requests).toHaveLength(0);
    } finally { process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true"; }
  });
});
