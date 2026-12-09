#!/usr/bin/env node
// Seeds a LOCAL database with a believable fleet so the dashboard can be exercised without real agents.
//   DATABASE_URL=postgres://postgres:test@127.0.0.1:55450/bk DATABASE_SSL=disable node scripts/seed-demo-data.mjs
// Idempotent: everything it creates is tagged 'demo-seed' and is wiped and recreated on each run (other data is untouched).
// Refuses to run unless DATABASE_URL points at 127.0.0.1 / localhost — it must never touch a real database.
import pg from "pg";

const url = process.env.DATABASE_URL;
let host = "";
try { host = new URL(url ?? "").hostname; } catch { /* handled below */ }
if (!url || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(host) || process.env.NODE_ENV === "production") {
  console.error("Refusing to seed: DATABASE_URL must be set and point at 127.0.0.1 or localhost (and NODE_ENV must not be production).");
  process.exit(2);
}
const client = new pg.Client({ connectionString: url, ssl: process.env.DATABASE_SSL === "disable" ? false : undefined });
await client.connect();
const q = (text, params) => client.query(text, params);

const MIN = 60, HOUR = 3600;
const ago = (sec) => `now() - interval '${Math.round(sec)} seconds'`;

try {
  await q("BEGIN");
  // ---- wipe previous demo data (children first) --------------------------------------------------------------------
  const demo = "(SELECT id FROM servers WHERE 'demo-seed' = ANY(tags))";
  const demoChecks = `(SELECT id FROM checks WHERE server_id IN ${demo})`;
  const demoIncidents = `(SELECT id FROM incidents WHERE check_id IN ${demoChecks})`;
  for (const sql of [
    `DELETE FROM notifications WHERE incident_id IN ${demoIncidents}`,
    `DELETE FROM incident_reports WHERE incident_id IN ${demoIncidents}`,
    `DELETE FROM incidents WHERE check_id IN ${demoChecks}`,
    `DELETE FROM maintenance_suppressions WHERE check_id IN ${demoChecks}`,
    `DELETE FROM check_result_hourly WHERE check_id IN ${demoChecks}`,
    `DELETE FROM check_result_keys WHERE check_id IN ${demoChecks}`,
    `DELETE FROM check_results WHERE check_id IN ${demoChecks}`,
    `DELETE FROM checks WHERE server_id IN ${demo}`,
    `DELETE FROM server_pm2_processes WHERE server_id IN ${demo}`,
    `DELETE FROM server_systemd_units WHERE server_id IN ${demo}`,
    `DELETE FROM server_docker_containers WHERE server_id IN ${demo}`,
    `DELETE FROM server_docker_images WHERE server_id IN ${demo}`,
    `DELETE FROM server_docker_networks WHERE server_id IN ${demo}`,
    `DELETE FROM server_docker_volumes WHERE server_id IN ${demo}`,
    `DELETE FROM server_resource_metrics WHERE server_id IN ${demo}`,
    `DELETE FROM status_events WHERE server_id IN ${demo}`,
    `DELETE FROM agent_credentials WHERE server_id IN ${demo}`,
    `DELETE FROM enrollment_tokens WHERE used_by_server IN ${demo}`,
    `DELETE FROM servers WHERE 'demo-seed' = ANY(tags)`,
  ]) await q(sql);

  // ---- servers ------------------------------------------------------------------------------------------------------
  const fleet = [
    { key: "web", name: "demo-aws-web-01", host: "10.0.1.11", env: "aws", status: "active", hb: 6, cpu: 23, mem: 48, disk: 41, os: "Ubuntu 22.04", ip: "10.0.1.11", region: "us-east-1", instance: "i-0a1b2c3d4e5f60001" },
    { key: "api", name: "demo-aws-api-02", host: "10.0.1.12", env: "aws", status: "active", hb: 8, cpu: 78, mem: 86, disk: 92, os: "Ubuntu 22.04", ip: "10.0.1.12", region: "us-east-1", instance: "i-0a1b2c3d4e5f60002" },
    { key: "db", name: "demo-onprem-db-01", host: "192.168.10.21", env: "on_prem", status: "stale", hb: 5 * MIN, cpu: 12, mem: 71, disk: 63, os: "Debian 12", ip: "192.168.10.21" },
    { key: "batch", name: "demo-onprem-batch-01", host: "192.168.10.22", env: "on_prem", status: "stale", hb: 3 * HOUR, cpu: null, mem: null, disk: null, os: "Debian 12", ip: "192.168.10.22" },
    { key: "new", name: "demo-onprem-new-01", host: "192.168.10.23", env: "on_prem", status: "pending", hb: null, cpu: null, mem: null, disk: null, os: null, ip: null },
  ];
  const id = {};
  for (const s of fleet) {
    const r = await q(
      `INSERT INTO servers (hostname, display_name, tags, status, enrolled_at, last_heartbeat, environment, aws_instance_id, aws_region, last_ip, agent_hostname, agent_version, os,
                            cpu_percent, mem_percent, disk_percent, resources_updated_at, agent_uptime_sec, agent_cpu_percent, agent_mem_mb, check_interval_sec)
       VALUES ($1, $2, ARRAY['production', 'demo-seed'], $3, now() - interval '30 days', ${s.hb === null ? "NULL" : ago(s.hb)}, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now(), $14, 1.2, 64, $15) RETURNING id`,
      [s.host, s.name, s.status, s.env, s.instance ?? null, s.region ?? null, s.ip, s.hb === null ? null : s.name.replace("demo-", ""), s.hb === null ? null : "1.9.0", s.os, s.cpu, s.mem, s.disk, s.hb === null ? null : 86400 * 6 + 1234, s.key === "api" ? 10 : 30]);
    id[s.key] = r.rows[0].id;
  }

  // ---- inventory ----------------------------------------------------------------------------------------------------
  const container = (k, name, image, status, health = null, restarts = 0, ports = "") => q(
    `INSERT INTO server_docker_containers (server_id, name, image, status, health, ports, restart_count, cpu_percent, mem_percent) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id[k], name, image, status, health, ports, restarts, Math.random() * 20, Math.random() * 30]);
  const unit = (k, name, active, o = {}) => q(
    `INSERT INTO server_systemd_units (server_id, unit_type, name, active_state, enabled_state, last_result, restart_count, crash_looping) VALUES ($1, $2, $3, $4, 'enabled', $5, $6, $7)`,
    [id[k], o.type ?? "service", name, active, o.lastResult ?? null, o.restarts ?? 0, o.crash ?? false]);
  const pm2 = (k, owner, name, status, restarts = 0) => q(
    `INSERT INTO server_pm2_processes (server_id, owner, name, status, restarts, crash_looping, started_at, cpu_percent, memory_bytes) VALUES ($1, $2, $3, $4, $5, $6, ${ago(2 * HOUR * 24)}, 3.5, 98000000)`,
    [id[k], owner, name, status, restarts, status === "errored" && restarts >= 3]);

  await container("web", "sutra-web", "sutra/web:2.4.1", "Up 2 days", "healthy", 0, "0.0.0.0:3000->3000/tcp");
  await container("web", "sutra-proxy", "nginx:1.27", "Up 2 days", null, 0, "0.0.0.0:80->80/tcp");
  await container("web", "cache", "redis:7", "Up 2 days", null, 0, "6379/tcp");
  await container("web", "migrations", "sutra/web:2.4.1", "Exited (0) 2 days ago");
  await unit("web", "nginx.service", "active"); await unit("web", "ssh.service", "active"); await unit("web", "logrotate.timer", "active", { type: "timer", lastResult: "success" });
  await pm2("web", "ubuntu", "web-ssr", "online"); await pm2("web", "ubuntu", "queue-worker", "online");

  await container("api", "sutra-api", "sutra/api:2.4.1", "Up 3 hours (unhealthy)", "unhealthy", 5, "0.0.0.0:4000->4000/tcp");
  await container("api", "sutra-jobs", "sutra/api:2.4.1", "Up 3 hours", "healthy");
  await container("api", "pg-sidecar", "postgres:16", "Up 3 hours");
  await unit("api", "redis.service", "inactive"); await unit("api", "nginx.service", "active"); await unit("api", "app.service", "failed", { restarts: 6, crash: true });
  await unit("api", "backup.timer", "active", { type: "timer", lastResult: "exit-code" });
  await pm2("api", "deploy", "api-gateway", "online"); await pm2("api", "deploy", "mailer", "errored", 5);

  await unit("db", "postgresql.service", "active"); await unit("db", "pgbouncer.service", "active"); await unit("db", "node-exporter.service", "active");
  await container("db", "wal-archiver", "sutra/wal:1.2", "Up 9 days");
  await unit("batch", "cron.service", "active"); await unit("batch", "nightly-report.timer", "active", { type: "timer", lastResult: "success" });
  await pm2("batch", "etl", "etl-runner", "stopped");

  // ---- checks + recent results ---------------------------------------------------------------------------------------
  const makeCheck = async (k, type, name, config, pattern, o = {}) => {
    const r = await q(
      `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity, enabled)
       VALUES ($1, $2, $3, $4, $5, 2, 2, 'critical', $6) RETURNING id`, [type, name, id[k], JSON.stringify(config), o.interval ?? (k === "api" ? 10 : 30), o.enabled ?? true]);
    const cid = r.rows[0].id;
    const detailFail = o.detail ?? { state: "inactive" };
    for (const [i, status] of pattern.entries()) {
      await q(`INSERT INTO check_results (check_id, status, source, idempotency_key, detail, received_at) VALUES ($1, $2, 'agent', $3, $4, ${ago((pattern.length - i) * 60 + 5)})`,
        [cid, status, `demo:${cid}:${i}`, JSON.stringify(status === "fail" ? detailFail : { state: "active" })]);
    }
    return cid;
  };
  const OK = ["ok", "ok", "ok", "ok", "ok", "ok"], FAIL = ["ok", "ok", "ok", "fail", "fail", "fail"];
  const c = {};
  c.webNginx = await makeCheck("web", "systemd_service", "nginx.service", { unit: "nginx.service" }, OK);
  c.webProxy = await makeCheck("web", "docker_container", "sutra-proxy", { container: "sutra-proxy" }, OK);
  c.webWeb = await makeCheck("web", "docker_container", "sutra-web", { container: "sutra-web" }, OK);
  c.webCache = await makeCheck("web", "docker_container", "cache", { container: "cache" }, OK);
  c.webSsr = await makeCheck("web", "pm2_process", "pm2:ubuntu/web-ssr", { owner: "ubuntu", name: "web-ssr" }, OK);
  await makeCheck("web", "systemd_timer", "logrotate.timer", { unit: "logrotate.timer" }, OK, { enabled: false });
  c.apiRedis = await makeCheck("api", "systemd_service", "redis.service", { unit: "redis.service" }, FAIL, { detail: { state: "inactive", restarts: 0, reason: "unit is not running", recentLogs: ["redis: Can't open the append only file: Permission denied", "systemd: redis.service: Failed with result 'exit-code'."] } });
  c.apiApp = await makeCheck("api", "systemd_service", "app.service", { unit: "app.service" }, FAIL, { detail: { state: "failed", restarts: 6, crashLooping: true } });
  c.apiContainer = await makeCheck("api", "docker_container", "sutra-api", { container: "sutra-api" }, FAIL, { detail: { state: "Up 3 hours (unhealthy)", restarts: 5, crashLooping: true } });
  c.apiGateway = await makeCheck("api", "pm2_process", "pm2:deploy/api-gateway", { owner: "deploy", name: "api-gateway" }, OK);
  c.apiMailer = await makeCheck("api", "pm2_process", "pm2:deploy/mailer", { owner: "deploy", name: "mailer" }, FAIL, { detail: { state: "errored", restarts: 5, crashLooping: true } });
  c.apiTimer = await makeCheck("api", "systemd_timer", "backup.timer", { unit: "backup.timer" }, OK);
  c.dbPg = await makeCheck("db", "systemd_service", "postgresql.service", { unit: "postgresql.service" }, ["ok", "ok", "ok", "ok"]);
  c.dbBouncer = await makeCheck("db", "systemd_service", "pgbouncer.service", { unit: "pgbouncer.service" }, ["ok", "ok", "ok", "ok"]);
  c.batchCron = await makeCheck("batch", "systemd_service", "cron.service", { unit: "cron.service" }, ["ok", "ok", "ok", "ok"]);
  c.batchEtl = await makeCheck("batch", "pm2_process", "pm2:etl/etl-runner", { owner: "etl", name: "etl-runner" }, ["ok", "ok", "fail", "fail"], { detail: { state: "stopped", restarts: 0 } });

  // ---- incidents ------------------------------------------------------------------------------------------------------
  const incident = async (cid, o) => {
    const r = await q(
      `INSERT INTO incidents (check_id, status, severity, opened_at, acknowledged_at, resolved_at, summary, auto_resolved)
       VALUES ($1, $2, $3, ${ago(o.openedAgo)}, ${o.ackAgo ? ago(o.ackAgo) : "NULL"}, ${o.resolvedAgo ? ago(o.resolvedAgo) : "NULL"}, $4, $5) RETURNING id`,
      [cid, o.status, o.severity ?? "critical", o.summary, o.auto ?? false]);
    return r.rows[0].id;
  };
  const note = (incidentId, channel, event, status, o = {}) => q(
    `INSERT INTO notifications (incident_id, channel, event_type, idempotency_key, status, attempts, sent_at, created_at, error_detail, skip_reason, next_attempt_at)
     VALUES ($1, $2, $3, $4, $5, $6, ${status === "sent" ? ago(o.ago ?? 60) : "NULL"}, ${ago(o.ago ?? 60)}, $7, $8, ${status === "retrying" ? "now() + interval '45 seconds'" : ago(o.ago ?? 60)})`,
    [incidentId, channel, event, `demo:${incidentId}:${channel}:${event}`, status, o.attempts ?? 1, o.error ?? null, o.skip ?? null]);
  const openIds = [];
  for (const [cid, summary, ack] of [[c.apiRedis, "redis.service has failed 3 consecutive checks", false], [c.apiContainer, "sutra-api has failed 3 consecutive checks", true], [c.apiMailer, "pm2:deploy/mailer has failed 2 consecutive checks", false]]) {
    const iid = await incident(cid, { status: ack ? "acknowledged" : "open", openedAgo: 9 * MIN, ackAgo: ack ? 4 * MIN : null, summary });
    openIds.push(iid);
    await note(iid, "dashboard", "failure", "sent", { ago: 9 * MIN });
    await note(iid, "teams", "failure", "sent", { ago: 9 * MIN });
    await note(iid, "smtp", "failure", "exhausted", { ago: 9 * MIN, attempts: 5, error: "SMTP connect ETIMEDOUT" });
    await note(iid, "power_automate", "failure", "skipped", { ago: 9 * MIN, skip: "channel_not_configured: Power Automate URL not configured" });
  }
  await note(openIds[0], "teams", "reminder", "retrying", { ago: 30, attempts: 2, error: "Teams returned 503" });
  const auto = await incident(c.webCache, { status: "resolved", openedAgo: 3 * HOUR, resolvedAgo: 2.5 * HOUR, auto: true, summary: "cache has failed 2 consecutive checks" });
  for (const ch of ["dashboard", "teams"]) { await note(auto, ch, "failure", "sent", { ago: 3 * HOUR }); await note(auto, ch, "recovery", "sent", { ago: 2.5 * HOUR }); }
  const manual = await incident(c.batchCron, { status: "resolved", openedAgo: 26 * HOUR, resolvedAgo: 25 * HOUR, auto: false, severity: "warning", summary: "cron.service has failed 3 consecutive checks" });
  await note(manual, "teams", "failure", "sent", { ago: 26 * HOUR }); await note(manual, "teams", "recovery", "sent", { ago: 25 * HOUR });
  const hb = await q(`INSERT INTO checks (check_type, name, server_id, config, severity, failure_threshold, recovery_threshold, interval_sec) VALUES ('agent_heartbeat', 'Agent heartbeat — demo-onprem-batch-01', $1, '{}', 'critical', 2, 1, 15) RETURNING id`, [id.batch]);
  await q(`INSERT INTO check_results (check_id, status, source, idempotency_key, detail, received_at) VALUES ($1, 'fail', 'worker', 'demo-hb-1', '{"ageMs": 10800000}', ${ago(2 * MIN)}), ($1, 'fail', 'worker', 'demo-hb-2', '{"ageMs": 10860000}', ${ago(MIN)})`, [hb.rows[0].id]);
  const offline = await incident(hb.rows[0].id, { status: "open", openedAgo: 2.9 * HOUR, summary: "No heartbeat from demo-onprem-batch-01 for over 90s — the monitoring agent or the host itself may be down." });
  await note(offline, "dashboard", "failure", "sent", { ago: 2.9 * HOUR }); await note(offline, "teams", "failure", "sent", { ago: 2.9 * HOUR });

  // ---- resource trend (6 h, 1 point/5 min) + recent feed events ----------------------------------------------------------
  for (const [k, base] of [["web", [25, 45, 41]], ["api", [70, 80, 90]], ["db", [12, 70, 63]]]) {
    await q(
      `INSERT INTO server_resource_metrics (server_id, cpu_percent, mem_percent, disk_percent, recorded_at)
       SELECT $1, LEAST(100, GREATEST(0, $2 + 15 * sin(g / 7.0) + random() * 6)), LEAST(100, GREATEST(0, $3 + 6 * sin(g / 11.0) + random() * 3)), $4, now() - (g * interval '5 minutes')
       FROM generate_series(0, 72) AS g`, [id[k], base[0], base[1], base[2]]);
  }
  for (const [type, k, subject, detail, secs] of [
    ["agent.disconnected", "db", "demo-onprem-db-01", "No heartbeat for 95s", 5 * MIN], ["incident.created", "api", "Database unhealthy: redis.service", "unit is not running", 9 * MIN],
    ["service.failed", "api", "redis.service", "unit is not running", 9 * MIN], ["docker.failed", "api", "sutra-api", "Up 3 hours (unhealthy)", 9 * MIN],
    ["server.health_changed", "api", "demo-aws-api-02", "healthy -> unhealthy", 9 * MIN], ["incident.auto_resolved", "web", "Docker container down: cache", "Check recovered", 2.5 * HOUR],
    ["docker.recovered", "web", "cache", "Back to normal", 2.5 * HOUR],
  ]) await q(`INSERT INTO status_events (type, server_id, subject, detail, at) VALUES ($1, $2, $3, $4, ${ago(secs)})`, [type, id[k], subject, detail]);

  await q("COMMIT");
  console.log("Seeded 5 demo servers (aws/on-prem; healthy, unhealthy, stale, offline, pending) with inventory, checks, results, incidents, notifications, metrics and events.");
} catch (error) {
  await q("ROLLBACK").catch(() => undefined);
  console.error("Seeding failed:", error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
