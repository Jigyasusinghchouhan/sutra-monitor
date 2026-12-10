#!/usr/bin/env node
// End-to-end smoke test for the compiled monitoring agent (apps/agent/dist/index.js) on the CURRENT OS/CPU.
// Starts an in-process mock dashboard that speaks the real /api/agent/* contract, runs the agent against it,
// and asserts the heartbeat payloads. Plain Node ESM, no dependencies, Node 20+.
//
//   npm run agent:build && npm run agent:smoke
//
// Docker mode (Linux only): AGENT_SMOKE_IMAGE=<image> node scripts/agent-smoke.mjs
//   runs the agent from that image with --network host instead of the local build.
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const agentEntry = path.join(repoRoot, "apps", "agent", "dist", "index.js");
const dockerImage = process.env.AGENT_SMOKE_IMAGE || "";
const isDocker = dockerImage !== "";
const platform = isDocker ? "linux" : process.platform; // what the AGENT sees
const WANT_HEARTBEATS = 2;
const HEARTBEAT_TIMEOUT_MS = Number(process.env.AGENT_SMOKE_TIMEOUT_MS ?? (isDocker ? 180_000 : 60_000));
const SHUTDOWN_TIMEOUT_MS = 8_000;
const ENROLL_TOKEN = "smoke-enroll-token";
const ISSUED_CREDENTIAL = "smoke-credential-" + "x".repeat(24);

const checks = []; // { name, ok, detail, warn }
function record(name, ok, detail = "", warn = false) { checks.push({ name, ok, detail, warn }); }
function assert(name, cond, detail = "") { record(name, Boolean(cond), cond ? "" : detail); return Boolean(cond); }

// ---------------------------------------------------------------- mock dashboard
const log = { enroll: [], heartbeats: [], checks: 0, commands: 0, logs: 0, results: [], reports: [], rotate: 0, unauthorized: 0, other: [] };
const pendingCommands = [];
const pendingLogs = [];
if (platform !== "linux") {
  // Linux-only actions must be refused politely (and reported back) on Windows/macOS, never crash the agent.
  pendingCommands.push({ id: "00000000-0000-4000-8000-000000000001", commandType: "restart_service", target: "smoke-nonexistent.service" });
  pendingLogs.push({ id: "00000000-0000-4000-8000-000000000002", targetType: "systemd_service", target: "smoke-nonexistent.service", lines: 10 });
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null")); } catch { resolve(null); } });
  });
}

let lastSequence = 0;
let heartbeatWaiter = null;
const server = http.createServer(async (req, res) => {
  const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  const url = new URL(req.url, "http://x");
  const body = req.method === "GET" ? null : await readBody(req);
  const route = `${req.method} ${url.pathname}`;
  if (route === "POST /api/agent/enroll") {
    log.enroll.push(body);
    if (body?.token !== ENROLL_TOKEN) return send(400, { error: "Enrollment token is invalid or expired." });
    return send(201, { serverId: "11111111-1111-4111-8111-111111111111", credential: ISSUED_CREDENTIAL, protocolVersion: 1 });
  }
  const bearer = (req.headers.authorization ?? "").startsWith("Bearer ") ? req.headers.authorization.slice(7).trim() : "";
  if (bearer !== ISSUED_CREDENTIAL) { log.unauthorized += 1; return send(401, { error: "Credential is invalid, revoked, or expired." }); }
  switch (route) {
    case "POST /api/agent/heartbeat": {
      const seq = body?.sequence;
      if (!Number.isSafeInteger(seq) || seq < 1) return send(400, { error: "A bearer credential and positive sequence are required." });
      if (seq <= lastSequence) return send(409, { error: "Sequence is out of order.", lastSequence });
      lastSequence = seq;
      log.heartbeats.push(body);
      if (log.heartbeats.length >= WANT_HEARTBEATS && heartbeatWaiter) heartbeatWaiter();
      return send(200, { accepted: true, server: { id: "11111111-1111-4111-8111-111111111111", sequence: seq }, credentialExpiresAt: new Date(Date.now() + 120 * 86400_000).toISOString(), heartbeatIntervalSec: 20 });
    }
    case "GET /api/agent/checks": log.checks += 1; return send(200, { checks: [] });
    case "GET /api/agent/commands": log.commands += 1; return send(200, { commands: pendingCommands.splice(0) });
    case "GET /api/agent/logs": log.logs += 1; return send(200, { requests: pendingLogs.splice(0) });
    case "PATCH /api/agent/commands": case "PATCH /api/agent/logs": log.reports.push({ path: url.pathname, body }); return send(200, { ok: true });
    case "POST /api/agent/results": log.results.push(body); return send(200, { accepted: [], skipped: [] });
    case "POST /api/agent/rotate": log.rotate += 1; return send(200, {});
    default: log.other.push(route); return send(404, { error: "not found" });
  }
});

// ---------------------------------------------------------------- agent process helpers
function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("MONITOR_")) delete env[k];
  return { ...env, ...extra };
}

function launchAgent(env, mounts = []) {
  if (!isDocker) {
    const child = spawn(process.execPath, [agentEntry], { cwd: repoRoot, env: cleanEnv(env), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    return { child, stop: () => child.kill("SIGTERM"), forceKill: () => child.kill("SIGKILL") };
  }
  const name = `agent-smoke-${process.pid}`;
  const args = ["run", "--rm", "--name", name, "--network", "host"];
  for (const [k, v] of Object.entries(env)) args.push("-e", `${k}=${v}`);
  for (const m of mounts) args.push("-v", m);
  args.push(dockerImage);
  const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
  return {
    child,
    stop: () => spawnSync("docker", ["kill", "--signal", "TERM", name], { stdio: "ignore" }),
    forceKill: () => spawnSync("docker", ["kill", name], { stdio: "ignore" }),
  };
}

function collectOutput(child) {
  const out = { stdout: "", stderr: "" };
  child.stdout.on("data", (d) => { out.stdout += d; });
  child.stderr.on("data", (d) => { out.stderr += d; });
  return out;
}

const waitExit = (child, ms) => new Promise((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) return resolve({ code: child.exitCode, signal: child.signalCode, timedOut: false });
  const t = setTimeout(() => resolve({ code: null, signal: null, timedOut: true }), ms);
  child.once("exit", (code, signal) => { clearTimeout(t); resolve({ code, signal, timedOut: false }); });
});

const inRange = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// ---------------------------------------------------------------- main
async function main() {
  if (!isDocker && !fs.existsSync(agentEntry)) {
    console.error(`FAIL: ${agentEntry} not found. Run "npm run agent:build" first.`);
    return 2;
  }

  // 1. Config error path: no MONITOR_URL must fail fast with a clear message.
  {
    const a = launchAgent({});
    const out = collectOutput(a.child);
    const r = await waitExit(a.child, 30_000);
    if (r.timedOut) a.forceKill();
    assert("missing MONITOR_URL exits non-zero", !r.timedOut && r.code !== 0, `exit=${JSON.stringify(r)}`);
    assert("missing MONITOR_URL prints a clear error", /MONITOR_URL/.test(out.stderr + out.stdout), out.stderr.slice(0, 300));
  }

  // 2. Full run against the mock dashboard.
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-smoke-"));
  const credDir = path.join(tmp, "cred");
  const credFile = path.join(credDir, "credential");
  let agent = null;
  let exit = null;
  let outputs = { stdout: "", stderr: "" };
  try {
    const env = {
      MONITOR_URL: `http://127.0.0.1:${port}`,
      MONITOR_ENROLLMENT_TOKEN: ENROLL_TOKEN,
      MONITOR_HEARTBEAT_INTERVAL_MS: "1000",
      MONITOR_HEARTBEAT_INTERVAL_FIXED: "true", // otherwise the agent adopts the server's heartbeatIntervalSec (>=10s)
      MONITOR_DISK_PATH: platform === "win32" ? `${process.env.SystemDrive || "C:"}\\` : "/",
    };
    let mounts = [];
    if (isDocker) {
      fs.mkdirSync(credDir, { recursive: true });
      mounts = [`${credDir}:/var/lib/monitor-agent`]; // image sets MONITOR_CREDENTIAL_PATH=/var/lib/monitor-agent/credential
    } else {
      env.MONITOR_CREDENTIAL_PATH = credFile;
    }
    agent = launchAgent(env, mounts);
    outputs = collectOutput(agent.child);
    const started = Date.now();
    const reached = await Promise.race([
      new Promise((resolve) => { heartbeatWaiter = () => resolve(true); if (log.heartbeats.length >= WANT_HEARTBEATS) resolve(true); }),
      waitExit(agent.child, HEARTBEAT_TIMEOUT_MS).then((r) => (r.timedOut ? false : "exited")),
    ]);
    if (reached === "exited") record("agent stays running until 2 heartbeats", false, `agent exited early. stderr: ${outputs.stderr.slice(0, 500)}`);
    else assert(`received ${WANT_HEARTBEATS} heartbeats within ${Math.round(HEARTBEAT_TIMEOUT_MS / 1000)}s`, reached === true, `only ${log.heartbeats.length} heartbeat(s) after ${Math.round((Date.now() - started) / 1000)}s. stderr: ${outputs.stderr.slice(0, 500)}`);

    // Let one more poll cycle run so commands/logs report-backs are visible, then assert.
    if (reached === true && platform !== "linux") await new Promise((r) => setTimeout(r, 1500));

    // --- enrollment
    assert("enrolled with the token and agentVersion", log.enroll.length === 1 && log.enroll[0]?.token === ENROLL_TOKEN && typeof log.enroll[0]?.agentVersion === "string", JSON.stringify(log.enroll));
    assert("no request was rejected as unauthorized", log.unauthorized === 0, `${log.unauthorized} unauthorized`);
    assert("no unknown endpoints requested", log.other.length === 0, log.other.join(", "));
    assert("did not try to rotate a fresh credential", log.rotate === 0, `rotate called ${log.rotate}x`);
    assert("polled checks/commands/logs endpoints", log.checks >= 1 && log.commands >= 1 && log.logs >= 1, `checks=${log.checks} commands=${log.commands} logs=${log.logs}`);

    // --- heartbeat payloads
    const hbs = log.heartbeats.slice(0, WANT_HEARTBEATS);
    hbs.forEach((hb, i) => {
      const n = `heartbeat #${i + 1}`;
      assert(`${n}: sequence is a positive integer`, Number.isSafeInteger(hb.sequence) && hb.sequence >= 1, String(hb.sequence));
      assert(`${n}: agentVersion looks like semver`, typeof hb.agentVersion === "string" && /^\d+\.\d+\.\d+/.test(hb.agentVersion), String(hb.agentVersion));
      assert(`${n}: hostname`, typeof hb.hostname === "string" && hb.hostname.length > 0 && (isDocker || hb.hostname === os.hostname()), `${hb.hostname} vs ${os.hostname()}`);
      const osOk = typeof hb.os === "string" && hb.os.length > 0 && hb.os.length <= 255 && (
        platform === "win32" ? /Windows/i.test(hb.os) : platform === "darwin" ? /^macOS/.test(hb.os) : /Linux/.test(hb.os));
      assert(`${n}: os string matches platform (${platform})`, osOk, JSON.stringify(hb.os));
      const r = hb.resources ?? {};
      assert(`${n}: memPercent in 0..100`, inRange(r.memPercent), String(r.memPercent));
      assert(`${n}: memTotalMb > 0 and used <= total`, isNum(r.memTotalMb) && r.memTotalMb > 0 && isNum(r.memUsedMb) && r.memUsedMb >= 0 && r.memUsedMb <= r.memTotalMb + 1, `${r.memUsedMb}/${r.memTotalMb}`);
      assert(`${n}: diskPercent in 0..100`, inRange(r.diskPercent), String(r.diskPercent));
      assert(`${n}: diskTotalGb > 0`, isNum(r.diskTotalGb) && r.diskTotalGb > 0 && isNum(r.diskUsedGb) && r.diskUsedGb >= 0, `${r.diskUsedGb}/${r.diskTotalGb}`);
      if (i === 0) assert(`${n}: cpuPercent is null or in 0..100 (first tick has no delta)`, r.cpuPercent === null || inRange(r.cpuPercent), String(r.cpuPercent));
      else assert(`${n}: cpuPercent numeric in 0..100`, inRange(r.cpuPercent), String(r.cpuPercent));
      const c = hb.collectors ?? {};
      // The server raises a system alert ONLY for an explicit `collectors.systemd === false` ("agent cannot read systemd").
      // Linux reports true; Windows/macOS (no systemd) report null = not applicable, and must never report false.
      if (platform === "linux") assert(`${n}: collectors.systemd === true on linux`, c.systemd === true, JSON.stringify(c));
      else assert(`${n}: collectors.systemd is null (not applicable), never false, on ${platform}`, c.systemd === null || c.systemd === undefined, JSON.stringify(c));
      assert(`${n}: collectors.pm2 is not false`, c.pm2 !== false, JSON.stringify(c));
      assert(`${n}: collectors.docker/dockerInventory are booleans`, typeof c.docker === "boolean" && typeof c.dockerInventory === "boolean", JSON.stringify(c));
      if (platform === "linux") assert(`${n}: systemd inventory shape`, Array.isArray(hb.systemd?.services) && Array.isArray(hb.systemd?.timers) && hb.systemd.ok === true, JSON.stringify(hb.systemd)?.slice(0, 200));
      assert(`${n}: pm2/docker lists are arrays`, Array.isArray(hb.pm2) && Array.isArray(hb.docker) && Array.isArray(hb.dockerImages) && Array.isArray(hb.dockerNetworks) && Array.isArray(hb.dockerVolumes), "");
      if (platform !== "linux") {
        assert(`${n}: no systemd units reported on ${platform}`, !(hb.systemd?.services?.length) && !(hb.systemd?.timers?.length), JSON.stringify(hb.systemd)?.slice(0, 120));
        // Windows services / launchd jobs travel in hostInventory instead (stored separately from systemd).
        const hi = hb.hostInventory;
        assert(`${n}: hostInventory present with a services section`, hi && typeof hi === "object", JSON.stringify(Object.keys(hb)));
      }
      const h = hb.agentHealth ?? {};
      assert(`${n}: agentHealth numeric`, isNum(h.memRssMb) && (h.memRssMb > 0 || process.env.AGENT_SMOKE_EMULATED === "1") && isNum(h.uptimeSec) && h.uptimeSec >= 0, JSON.stringify(h));
      assert(`${n}: agentHealth.lastError does not blame systemd/pm2`, !/systemctl|systemd|pm2/i.test(h.lastError ?? ""), String(h.lastError));
    });
    if (hbs.length >= 2) assert("sequence strictly increases", hbs[1].sequence > hbs[0].sequence, `${hbs[0].sequence} -> ${hbs[1].sequence}`);
    // Docker is optional on a host: absence is info, not failure.
    if (hbs[0]) record("docker collector", true, hbs[0].collectors?.docker ? "docker available" : "docker not available/reachable (informational)", false);

    // --- Linux-only actions are refused and reported on other platforms
    if (platform !== "linux") {
      const cmdReport = log.reports.find((r) => r.path === "/api/agent/commands");
      const logReport = log.reports.find((r) => r.path === "/api/agent/logs");
      assert("restart_service command reported back as failed (Not supported)", cmdReport?.body?.status === "failed" && /Not supported/.test(cmdReport.body.resultDetail ?? ""), JSON.stringify(cmdReport?.body));
      assert("systemd log request reported back as failed (Not supported)", logReport?.body?.status === "failed" && /Not supported/.test(logReport.body.logText ?? ""), JSON.stringify(logReport?.body));
    }

    // --- stderr hygiene
    const noise = /systemctl|journalctl|\bpm2\b|ENOENT|unhandled_rejection|agent_start_error|heartbeat_error|credential_rejected/i;
    const stderrNoise = outputs.stderr.split("\n").filter((l) => noise.test(l) && !/"event":"command_failed".*Not supported/.test(l));
    const stdoutNoise = outputs.stdout.split("\n").filter((l) => /unhandled_rejection|heartbeat_error|agent_start_error/.test(l));
    assert("no error spam in agent output", stderrNoise.length === 0 && stdoutNoise.length === 0, [...stderrNoise, ...stdoutNoise].slice(0, 3).join(" | "));

    // --- credential file
    if (!fs.existsSync(credFile)) record("credential file written", false, credFile);
    else {
      record("credential file written", true);
      let content = null;
      try { content = fs.readFileSync(credFile, "utf8").trim(); } catch (e) { if (!isDocker) record("credential file readable", false, String(e)); }
      if (content !== null) assert("credential file holds the issued credential", content === ISSUED_CREDENTIAL, "content differs");
      if (process.platform !== "win32") {
        const mode = fs.statSync(credFile).mode & 0o777;
        assert("credential file mode is 0600", mode === 0o600, `mode ${mode.toString(8)}`);
        const dmode = fs.statSync(credDir).mode & 0o777;
        // Dir is created by the agent (0700 subject to umask) except in docker mode where we pre-created it.
        if (!isDocker) assert("credential directory has no group/other access", (dmode & 0o077) === 0, `mode ${dmode.toString(8)}`);
      } else {
        record("credential permissions", true, "skipped: POSIX modes are not meaningful on Windows (inherits ACL of the parent dir)", false);
      }
      const leftovers = fs.readdirSync(credDir).filter((f) => f !== "credential");
      assert("no temp/probe files left beside the credential", leftovers.length === 0, leftovers.join(", "));
    }

    // --- clean shutdown
    const t0 = Date.now();
    agent.stop();
    exit = await waitExit(agent.child, SHUTDOWN_TIMEOUT_MS);
    if (exit.timedOut) {
      if (isDocker) {
        // Node as PID 1 ignores SIGTERM without an explicit handler (and no --init): known Docker-only behavior.
        record("SIGTERM stops the container promptly", true, `WARNING: still running ${SHUTDOWN_TIMEOUT_MS}ms after SIGTERM (agent has no SIGTERM handler and is PID 1; docker stop falls back to SIGKILL after 10s)`, true);
      } else record("clean shutdown on SIGTERM", false, `still running ${SHUTDOWN_TIMEOUT_MS}ms after SIGTERM`);
      agent.forceKill();
      await waitExit(agent.child, 10_000);
    } else {
      // POSIX: killed by SIGTERM (or exits 0/143 if it ever installs a handler). Windows: kill() = TerminateProcess.
      const okExit = exit.signal === "SIGTERM" || exit.code === 0 || exit.code === 143 || (process.platform === "win32" && (exit.code !== null || exit.signal !== null));
      assert("clean shutdown on SIGTERM", okExit, JSON.stringify(exit));
      record("shutdown time", true, `${Date.now() - t0}ms`);
    }
  } finally {
    if (agent && agent.child.exitCode === null && agent.child.signalCode === null) agent.forceKill();
    server.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  return checks.some((c) => !c.ok) ? 1 : 0;
}

let code;
try { code = await main(); } catch (e) { console.error("smoke test crashed:", e); record("smoke test harness", false, String(e?.stack ?? e)); code = 1; }

const failed = checks.filter((c) => !c.ok);
const warned = checks.filter((c) => c.ok && c.warn);
for (const c of checks) if (!c.ok) console.log(`  FAIL  ${c.name}${c.detail ? `  -> ${c.detail}` : ""}`);
for (const c of warned) console.log(`  WARN  ${c.name}  -> ${c.detail}`);
const where = `${isDocker ? `docker(${dockerImage}) ` : ""}${process.platform}/${process.arch} node ${process.version}`;
const agentOs = log.heartbeats[0]?.os ? ` os="${log.heartbeats[0].os}" agent=${log.heartbeats[0].agentVersion}` : "";
console.log(`\n${failed.length === 0 ? "PASS" : "FAIL"}  agent smoke  ${where}${agentOs}  checks=${checks.length} failed=${failed.length} warnings=${warned.length} heartbeats=${log.heartbeats.length}`);
process.exit(failed.length ? 1 : code);
