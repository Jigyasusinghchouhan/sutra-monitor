import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";
import { encryptSecret } from "../../src/lib/secrets";
import { processNotifications } from "../../apps/worker/src/notifications";

process.env.MONITOR_ENCRYPTION_KEY = "a".repeat(64);
process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true";

const pool = hasDb ? makePool() : (null as never);
let server: http.Server;
let hookUrl: string;
let requests: Array<{ path: string; body: string; headers: http.IncomingHttpHeaders }> = [];

beforeAll(async () => {
  if (!hasDb) return;
  server = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c));
    req.on("end", () => { requests.push({ path: req.url ?? "", body, headers: req.headers }); res.statusCode = 200; res.end("ok"); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.MONITOR_PAGERDUTY_EVENTS_URL = `${hookUrl}/pd`; // never talk to the real PagerDuty from tests
});
afterAll(async () => { server?.close(); await pool?.end(); });

async function run() { const c = await pool.connect(); try { await processNotifications(c); } finally { c.release(); } }
async function channel(kind: string, path: string, opts: { policyOnly?: boolean; signing?: string } = {}) {
  const r = await pool.query(
    `INSERT INTO notification_channels (kind, name, target_ciphertext, signing_secret_ciphertext, policy_only) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [kind, `${kind}-${path}`, encryptSecret(`${hookUrl}${path}`), opts.signing ? encryptSecret(opts.signing) : null, opts.policyOnly ?? false]);
  return r.rows[0].id as string;
}
/** An open incident with its dashboard row, like the worker's evaluate step leaves it. */
async function incident(status = "open", openedMinutesAgo = 0, serverId: string | null = null) {
  const check = await makeCheck(pool, serverId ? { server_id: serverId, check_type: "systemd_service" } : {});
  const inc = await pool.query("INSERT INTO incidents (check_id, severity, summary, status, opened_at) VALUES ($1, 'critical', 'it broke', $2, now() - ($3 * interval '1 minute')) RETURNING id", [check.id, status, openedMinutesAgo]);
  const id = inc.rows[0].id as string;
  await pool.query("INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, status, sent_at) VALUES ($1, 'dashboard', 'failure', $2, 'sent', now())", [id, `dashboard:failure:${id}`]);
  return { id, checkId: check.id as string };
}

describe.skipIf(!hasDb)("extra channels, escalation policies, grouping, maintenance (real Postgres)", () => {
  beforeEach(async () => {
    await reset(pool);
    await pool.query("TRUNCATE notification_channels, escalation_policies, maintenance_windows CASCADE");
    requests = [];
  });

  it("fans a new incident out to every enabled channel and signs the generic webhook", async () => {
    await channel("slack", "/slack");
    await channel("webhook", "/hook", { signing: "x".repeat(20) });
    await pool.query("UPDATE notification_channels SET created_at = now() - interval '1 hour'");
    await incident();
    await run();
    expect(requests.map((r) => r.path).sort()).toEqual(["/hook", "/slack"]);
    const hook = requests.find((r) => r.path === "/hook")!;
    expect(String(hook.headers["x-sutra-signature"])).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(JSON.parse(hook.body).event).toBe("failure");
  });

  it("policy-only channels get nothing automatically; escalation steps fire on schedule and only while unacknowledged", async () => {
    const immediate = await channel("slack", "/immediate", { policyOnly: true });
    const later = await channel("pagerduty", "/later", { policyOnly: true });
    const policy = await pool.query("INSERT INTO escalation_policies (name) VALUES ('p') RETURNING id");
    await pool.query("INSERT INTO escalation_steps (policy_id, step_order, delay_minutes, channel_id) VALUES ($1, 1, 0, $2), ($1, 2, 10, $3)", [policy.rows[0].id, immediate, later]);
    const young = await incident("open", 2);
    const old = await incident("open", 30);
    const acked = await incident("acknowledged", 30);
    await run();
    const sent = await pool.query("SELECT incident_id, channel_id, event_type FROM notifications WHERE channel_id IS NOT NULL AND status = 'sent'");
    const key = (i: string, c: string) => sent.rows.find((r) => r.incident_id === i && r.channel_id === c);
    expect(key(young.id, immediate)).toBeTruthy(); expect(key(young.id, later)).toBeUndefined();
    expect(key(old.id, later)?.event_type).toBe("escalation");
    expect(key(acked.id, immediate)).toBeTruthy(); expect(key(acked.id, later)).toBeUndefined();
    await run(); // idempotent: no duplicates
    expect((await pool.query("SELECT count(*)::int AS n FROM notifications WHERE channel_id IS NOT NULL")).rows[0].n).toBe(sent.rowCount);
  });

  it("sends one recovery per channel that announced the incident, as a PagerDuty-style resolve", async () => {
    await channel("webhook", "/hook");
    await pool.query("UPDATE notification_channels SET created_at = now() - interval '1 hour'");
    const inc = await incident();
    await run();
    await pool.query("UPDATE incidents SET status = 'resolved', resolved_at = now() WHERE id = $1", [inc.id]);
    await run(); await run();
    expect(requests.map((r) => JSON.parse(r.body).event)).toEqual(["failure", "recovery"]);
  });

  it("holds new failure notices for the grouping window, then sends related ones together", async () => {
    await channel("slack", "/slack");
    await pool.query("UPDATE notification_channels SET created_at = now() - interval '1 hour'");
    await pool.query("INSERT INTO notification_settings (id, group_window_seconds) VALUES (true, 60) ON CONFLICT (id) DO UPDATE SET group_window_seconds = 60");
    const srv = (await pool.query("INSERT INTO servers (display_name, hostname) VALUES ('web-1', 'web-1') RETURNING id")).rows[0].id as string;
    await incident("open", 0, srv); await incident("open", 0, srv);
    await run();
    expect(requests).toHaveLength(0); // still inside the window
    await pool.query("UPDATE notifications SET created_at = now() - interval '2 minutes' WHERE channel = 'slack'");
    await run();
    expect(requests).toHaveLength(1); // one grouped message
    expect(JSON.parse(requests[0].body).text).toBe("2 checks failing on web-1");
  });

  it("discards notices of an already-open incident while a maintenance window covers its check", async () => {
    await channel("slack", "/slack");
    await pool.query("UPDATE notification_channels SET created_at = now() - interval '1 hour'");
    const inc = await incident();
    await pool.query("INSERT INTO maintenance_windows (scope, check_id, starts_at, ends_at) VALUES ('check', $1, now() - interval '1 minute', now() + interval '1 hour')", [inc.checkId]);
    await run();
    expect(requests).toHaveLength(0);
    const row = await pool.query("SELECT status, skip_reason FROM notifications WHERE channel = 'slack'");
    expect(row.rows[0]).toMatchObject({ status: "skipped", skip_reason: "maintenance_window" });
  });
});
