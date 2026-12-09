import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addResults, hasDb, makeCheck, makePool, reset } from "./helpers";
import { encryptSecret } from "../../src/lib/secrets";
import { evaluateIncident, queueEscalations, queueReminders, resolveOrphanedIncidents, type Check } from "../../apps/worker/src/incidents";
import { processNotifications } from "../../apps/worker/src/notifications";

process.env.MONITOR_ENCRYPTION_KEY = "a".repeat(64);
process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true";
const pool = hasDb ? makePool() : (null as never);
let hook: http.Server; let url = ""; let hits: string[] = [];
beforeAll(async () => {
  if (!hasDb) return;
  hook = http.createServer((q, r) => { hits.push(q.url ?? ""); q.resume(); q.on("end", () => r.end("ok")); });
  await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(hook.address() as AddressInfo).port}`;
});
afterAll(async () => { hook?.close(); await pool?.end(); });
const run = async () => { const c = await pool.connect(); try { await processNotifications(c); } finally { c.release(); } };
const cfg = (escalation = true) => pool.query(`INSERT INTO notification_settings (id, teams_webhook_ciphertext, escalation_teams_webhook_ciphertext) VALUES (true, $1, $2) ON CONFLICT (id) DO UPDATE SET teams_webhook_ciphertext = $1, escalation_teams_webhook_ciphertext = $2`, [encryptSecret(`${url}/teams`), escalation ? encryptSecret(`${url}/esc`) : null]);

describe.skipIf(!hasDb)("review round 1 regressions (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); hits = []; });

  it("a brand-new incident does not also get a 'Still open' reminder, even when its failure notice is deferred", async () => {
    const check = await makeCheck(pool);
    await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 'x')", [check.id]);
    const inc = (await pool.query("SELECT id FROM incidents")).rows[0].id;
    await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, next_attempt_at) VALUES ($1, 'teams', 'failure', 'k1', now() + interval '20 minutes')", [inc]);
    const c = await pool.connect(); try { await queueReminders(c, 30); } finally { c.release(); }
    expect((await pool.query("SELECT 1 FROM notifications WHERE event_type = 'reminder'")).rowCount).toBe(0);
  });

  it("incidents of archived / paused / disabled checks are resolved, not left open to remind and escalate forever", async () => {
    const a = await makeCheck(pool, { name: "a" }); const b = await makeCheck(pool, { name: "b" }); const live = await makeCheck(pool, { name: "live" });
    for (const ch of [a, b, live]) await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 'x')", [ch.id]);
    await pool.query("UPDATE checks SET archived_at = now() WHERE id = $1", [a.id]);
    await pool.query("UPDATE checks SET paused_at = now() WHERE id = $1", [b.id]);
    const c = await pool.connect(); try { expect(await resolveOrphanedIncidents(c)); } finally { c.release(); }
    const rows = await pool.query("SELECT c.name, i.status FROM incidents i JOIN checks c ON c.id = i.check_id ORDER BY c.name");
    expect(rows.rows).toEqual([{ name: "a", status: "resolved" }, { name: "b", status: "resolved" }, { name: "live", status: "open" }]);
    const esc = await pool.connect(); try { await pool.query("UPDATE incidents SET opened_at = now() - interval '1 hour'"); await queueEscalations(esc, 15); } finally { esc.release(); }
    expect((await pool.query("SELECT 1 FROM notifications WHERE event_type = 'escalation'")).rowCount).toBe(1); // only the live check
  });

  it("recovery notices only go to channels that announced the failure (no orphan 'Recovery' from a flapper)", async () => {
    await cfg();
    const check = await makeCheck(pool, { failure_threshold: 1 });
    await pool.query("UPDATE checks SET id = id WHERE id = $1", [check.id]);
    await addResults(pool, check.id, ["fail"]);
    const c = await pool.connect();
    try {
      await evaluateIncident(c, check as Check, 30); // opens incident, failure notices queued (no prior incident -> no hold)
      await pool.query("UPDATE notifications SET status = 'sent', sent_at = now() WHERE channel = 'teams' AND event_type = 'failure'"); // only Teams announced it
      await pool.query("UPDATE notifications SET status = 'skipped' WHERE channel IN ('smtp', 'power_automate')");
      await pool.query("INSERT INTO check_results (check_id, status, source, idempotency_key) VALUES ($1, 'ok', 'worker', 'ok1')", [check.id]);
      await evaluateIncident(c, check as Check, 30);
    } finally { c.release(); }
    const rec = await pool.query("SELECT channel FROM notifications WHERE event_type = 'recovery' AND channel <> 'dashboard' ORDER BY channel");
    expect(rec.rows).toEqual([{ channel: "teams" }]);
  });

  it("a flapper's second incident, held then recovered, produces neither a failure nor a recovery page", async () => {
    await cfg();
    const check = await makeCheck(pool, { failure_threshold: 1 });
    const c = await pool.connect();
    try {
      await pool.query("INSERT INTO incidents (check_id, severity, summary, status, resolved_at) VALUES ($1, 'critical', 'old', 'resolved', now() - interval '5 minutes')", [check.id]);
      await addResults(pool, check.id, ["fail"]);
      await evaluateIncident(c, check as Check, 30);
      expect((await pool.query("SELECT 1 FROM notifications WHERE event_type = 'failure' AND channel = 'teams' AND next_attempt_at > now() + interval '10 minutes'")).rowCount).toBe(1);
      await pool.query("INSERT INTO check_results (check_id, status, source, idempotency_key) VALUES ($1, 'ok', 'worker', 'ok-f')", [check.id]);
      await evaluateIncident(c, check as Check, 30);
    } finally { c.release(); }
    expect((await pool.query("SELECT 1 FROM notifications WHERE event_type = 'recovery' AND channel <> 'dashboard'")).rowCount).toBe(0);
  });

  it("a skipped (unconfigured) notice refunds its attempt, and an automatic escalation is dropped once acknowledged but a manual one is not", async () => {
    await cfg(false);
    const check = await makeCheck(pool);
    const inc = (await pool.query("INSERT INTO incidents (check_id, severity, summary, status) VALUES ($1, 'critical', 'x', 'acknowledged') RETURNING id", [check.id])).rows[0].id;
    await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key) VALUES ($1, 'smtp', 'failure', 'sk1')", [inc]);
    await run();
    const sk = (await pool.query("SELECT status, attempts FROM notifications WHERE idempotency_key = 'sk1'")).rows[0];
    expect(sk).toEqual({ status: "skipped", attempts: 0 });

    await cfg(true);
    await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key) VALUES ($1, 'teams', 'escalation', 'auto-esc')", [inc]);
    await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, message) VALUES ($1, 'teams', 'escalation', 'man-esc', 'manual')", [inc]);
    await run();
    expect((await pool.query("SELECT skip_reason FROM notifications WHERE idempotency_key = 'auto-esc'")).rows[0].skip_reason).toBe("incident_acknowledged_before_escalation");
    expect((await pool.query("SELECT status FROM notifications WHERE idempotency_key = 'man-esc'")).rows[0].status).toBe("sent");
  });

  it("a blackholed endpoint cannot make a pass take longer than its budget (bounded concurrency)", async () => {
    await cfg();
    const slow = http.createServer(() => { /* never answers */ });
    await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
    await pool.query("UPDATE notification_settings SET teams_webhook_ciphertext = $1", [encryptSecret(`http://127.0.0.1:${(slow.address() as AddressInfo).port}/x`)]);
    for (let i = 0; i < 10; i++) {
      const ch = await makeCheck(pool, { name: `s${i}` });
      const inc = (await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 'x') RETURNING id", [ch.id])).rows[0].id;
      await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key) VALUES ($1, 'teams', 'recovery', $2)", [inc, `slow-${i}`]);
    }
    const started = Date.now();
    await run();
    // 10 sends / concurrency 5 x 10s timeout = ~20s, not 100s serial
    expect(Date.now() - started).toBeLessThan(40_000);
    expect((await pool.query("SELECT DISTINCT status FROM notifications")).rows.map((r) => r.status)).toEqual(["retrying"]);
    slow.closeAllConnections(); slow.close();
  }, 60_000);
});
