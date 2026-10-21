import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb, makePool, reset } from "./helpers";
import { encryptSecret } from "../../src/lib/secrets";
import { emailHtml, processNotifications, type Notification } from "../../apps/worker/src/notifications";
import { evaluateIncident, type Check } from "../../apps/worker/src/incidents";

process.env.MONITOR_ENCRYPTION_KEY = "c".repeat(64);
process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true";

const pool = hasDb ? makePool() : (null as never);
let hook: http.Server; let hookUrl: string; let bodies: Array<{ path: string; json: any }> = [];
beforeAll(async () => {
  if (!hasDb) return;
  hook = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { bodies.push({ path: req.url ?? "", json: JSON.parse(b || "{}") }); res.end("ok"); }); });
  await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
  hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}`;
});
afterAll(async () => { hook?.close(); await pool?.end(); });

async function run() { const c = await pool.connect(); try { await processNotifications(c); } finally { c.release(); } }
async function cycle(check: Check) { const c = await pool.connect(); try { await evaluateIncident(c, check, 0); await processNotifications(c); } finally { c.release(); } }
const cardText = (card: any) => JSON.stringify(card);
const facts = (card: any): Record<string, string> => Object.fromEntries((card.body.find((b: any) => b.type === "FactSet")?.facts ?? []).map((f: any) => [f.title, f.value]));

describe.skipIf(!hasDb)("alert content (Teams card / Power Automate payload / email) — real Postgres", () => {
  beforeEach(async () => {
    await reset(pool); bodies = [];
    await pool.query("TRUNCATE server_docker_containers CASCADE");
    await pool.query(`INSERT INTO notification_settings (id, teams_webhook_ciphertext, power_automate_url_ciphertext) VALUES (true, $1, $2) ON CONFLICT (id) DO UPDATE SET teams_webhook_ciphertext = $1, power_automate_url_ciphertext = $2`,
      [encryptSecret(`${hookUrl}/teams`), encryptSecret(`${hookUrl}/pa`)]);
  });

  async function scenario(env: "aws" | "on_prem" = "aws") {
    const s = await pool.query("INSERT INTO servers (hostname, display_name, status, enrolled_at, environment) VALUES ('h', 'Prod <web> 1', 'active', now(), $1) RETURNING id", [env]);
    const c = await pool.query(
      `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity)
       VALUES ('systemd_service', 'redis.service', $1, '{"unit": "redis.service"}', 20, 2, 1, 'critical') RETURNING id, check_type AS "checkType", name, config, server_id AS "serverId", interval_sec AS "intervalSec", failure_threshold AS "failureThreshold", recovery_threshold AS "recoveryThreshold", severity`, [s.rows[0].id]);
    const detail = JSON.stringify({ state: "failed", reason: "exit-code 1", restarts: 4, recentLogs: ["starting", "FATAL: bind failed", "password=hunter2 token: abc123"] });
    for (const i of [0, 1]) await pool.query("INSERT INTO check_results (check_id, status, source, idempotency_key, detail) VALUES ($1, 'fail', 'agent', $2, $3)", [c.rows[0].id, `f${i}`, detail]);
    return c.rows[0] as Check;
  }

  it("failure: server, AWS tag, issue type, component, status, detected time, error details, log excerpt (secrets redacted), auto-resolve note — in Teams and Power Automate", async () => {
    const check = await scenario("aws");
    await cycle(check); // evaluate -> queue -> deliver, in ONE pass
    const teams = bodies.find((b) => b.path === "/teams")!.json;
    expect(facts(teams)).toMatchObject({
      Server: "Prod <web> 1", Hosting: "AWS", Issue: "Database unhealthy", Component: "redis.service", Status: "Failing",
      Detected: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/), Details: "exit-code 1 · state: failed · 4 restarts",
    });
    const text = cardText(teams);
    expect(text).toContain("FATAL: bind failed"); expect(text).toContain("Will auto-resolve when the check recovers");
    expect(text).not.toMatch(/hunter2|abc123/); expect(text).toContain("[redacted]");
    const pa = bodies.find((b) => b.path === "/pa")!.json;
    expect(pa).toMatchObject({
      eventType: "failure", serverName: "Prod <web> 1", hosting: "AWS", issueType: "Database unhealthy", component: "redis.service", status: "Failing", resolution: null, resolvedAt: null,
      details: { state: "failed", reason: "exit-code 1", restarts: 4, logExcerpt: expect.arrayContaining(["FATAL: bind failed"]) }, note: "Will auto-resolve when the check recovers.", detectedAt: expect.anything(),
    });
    expect(JSON.stringify(pa)).not.toMatch(/hunter2/);
  });

  it("on-prem servers are tagged On-Prem", async () => {
    await cycle(await scenario("on_prem"));
    expect(facts(bodies.find((b) => b.path === "/teams")!.json).Hosting).toBe("On-Prem");
  });

  it("recovery: 'Auto-resolved' + resolved time when the worker closed it; 'Resolved manually' when a human did", async () => {
    const check = await scenario();
    await cycle(check);
    bodies = [];
    await pool.query("INSERT INTO check_results (check_id, status, source, idempotency_key) VALUES ($1, 'ok', 'agent', 'ok1')", [check.id]);
    await cycle(check);
    const rec = bodies.find((b) => b.path === "/teams")!.json;
    expect(facts(rec)).toMatchObject({ Status: "Recovered", Resolution: "Auto-resolved", Resolved: expect.stringMatching(/UTC$/), Hosting: "AWS", Component: "redis.service" });
    expect(cardText(rec)).not.toContain("Will auto-resolve");
    expect(bodies.find((b) => b.path === "/pa")!.json).toMatchObject({ eventType: "recovery", resolution: "Auto-resolved", autoResolved: true, resolvedAt: expect.anything(), note: null });

    // manual: flip the flag the API sets, queue a fresh recovery notification, deliver
    bodies = [];
    await pool.query("UPDATE incidents SET auto_resolved = false");
    await pool.query("UPDATE notifications SET status = 'pending', next_attempt_at = now(), attempts = 0 WHERE event_type = 'recovery' AND channel = 'teams'");
    await run();
    expect(facts(bodies.find((b) => b.path === "/teams")!.json).Resolution).toBe("Resolved manually");
  });

  it("email HTML contains every field and escapes hostile text", async () => {
    const n: Notification = {
      id: "1", channel: "smtp", eventType: "failure", attempts: 1, maxAttempts: 5, incidentStatus: "open", message: null, checkName: "<img src=x onerror=alert(1)>", checkType: "docker_container",
      serverId: "s", serverName: "Prod <b>1</b>", summary: "x", severity: "critical", incidentId: "i", openedAt: "2026-01-02T03:04:05Z",
      environment: "aws", config: { container: "<script>alert(1)</script>" }, image: null, resolvedAt: null, autoResolved: false,
      failureDetail: { state: "Exited (1)", error: "boom <&>", recentLogs: ["<b>log</b>"] },
    };
    const html = emailHtml(n, "[critical] Incident: x");
    for (const needle of ["Prod &lt;b&gt;1&lt;/b&gt;", "AWS", "Docker container down", "&lt;script&gt;alert(1)&lt;/script&gt;", "CRITICAL", "2026-01-02 03:04:05 UTC", "boom &lt;&amp;&gt;", "&lt;b&gt;log&lt;/b&gt;", "Will auto-resolve when the check recovers."]) expect(html).toContain(needle);
    expect(html).not.toMatch(/<script|<img|<b>/);
    const rec = emailHtml({ ...n, eventType: "recovery", resolvedAt: "2026-01-02T04:00:00Z", autoResolved: true }, "[critical] Recovery: x");
    expect(rec).toContain("Auto-resolved"); expect(rec).toContain("2026-01-02 04:00:00 UTC"); expect(rec).not.toContain("Will auto-resolve");
  });

  it("latency: an incident opened and its notification delivered inside ONE evaluate->queue->deliver pass (well under a few seconds)", async () => {
    const check = await scenario();
    const started = Date.now();
    await cycle(check);
    const row = (await pool.query("SELECT i.opened_at, n.sent_at FROM incidents i JOIN notifications n ON n.incident_id = i.id WHERE n.channel = 'teams'")).rows[0];
    expect(row.sent_at).not.toBeNull();
    expect(new Date(row.sent_at).getTime() - new Date(row.opened_at).getTime()).toBeLessThan(3000);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
