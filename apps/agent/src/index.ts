import { execFile } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { PM2_OWNER_RE, buildPm2Shell, parsePm2Jlist, parsePm2Target, pm2Candidates, pm2Target, recentRestarts, type Pm2Process } from "./pm2.js";
import os from "node:os";
import { statfs } from "node:fs/promises";
import { promisify } from "node:util";
import { MAX_PROCESSES, WIN_NET_SCRIPT, WIN_PORTS_SCRIPT, WIN_PROCESSES_SCRIPT, WIN_SERVICES_SCRIPT, WIN_TASKS_SCRIPT, WIN_VOLUMES_SCRIPT, applyCpuDeltas, parseCrontab, parseDf, parseLaunchctlList, parseLsofListen, parseNetstatIb, parsePs, parseProcNetDev, parseSs, parseWindowsNet, parseWindowsPorts, parseWindowsProcesses, parseWindowsServices, parseWindowsTasks, parseWindowsVolumes, pm2OwnerFor, rankProcesses, throughput, type HostService, type ListeningPort, type RawProcess, type ScheduledTask, type TopProcess, type Volume } from "./hostinfo.js";
import { startStatsd, statsdAggregator } from "./statsd.js";
import { defaultCredentialPath, defaultDiskPath, formatOsName, isLinuxOnlyAction, normalizePlatform, parseVmStatAvailableMb, unsupportedMessage } from "./platform.js";

const execFileAsync = promisify(execFile);
const monitorUrl = (process.env.MONITOR_URL ?? "").replace(/\/$/, "");
const enrollmentToken = process.env.MONITOR_ENROLLMENT_TOKEN;
const platform = normalizePlatform(process.platform);
const isRoot = typeof process.getuid === "function" ? process.getuid() === 0 : false;
const credentialPath = process.env.MONITOR_CREDENTIAL_PATH ?? defaultCredentialPath(platform, process.env, { isRoot, homedir: os.homedir() });
let heartbeatIntervalMs = Number(process.env.MONITOR_HEARTBEAT_INTERVAL_MS ?? 10_000);
const intervalPinnedByEnv = process.env.MONITOR_HEARTBEAT_INTERVAL_MS !== undefined && process.env.MONITOR_HEARTBEAT_INTERVAL_FIXED === "true";
const AGENT_VERSION = "0.7.0"; // bump on every agent change so the dashboard shows which hosts are current
const agentVersion = process.env.MONITOR_AGENT_VERSION ?? AGENT_VERSION;
const diskPath = process.env.MONITOR_DISK_PATH ?? defaultDiskPath(platform, process.env);

if (!monitorUrl) throw new Error("MONITOR_URL is required");

let sequence = Date.now();
let lastCpuSample: { idle: number; total: number } | null = null;
const agentStartedAt = Date.now();
let lastProcessCpuUsage = process.cpuUsage();
let lastProcessCpuSampleAt = Date.now();
let lastCollectionError: { message: string; at: string } | null = null;

/** The agent's own CPU% since the previous sample — same idle/total delta technique as the host
 * CPU reading, but against this process's own cpuUsage() rather than os.cpus(). */
function readAgentProcessCpuPercent(): number | null {
  const now = Date.now();
  const usage = process.cpuUsage(lastProcessCpuUsage);
  const elapsedMs = now - lastProcessCpuSampleAt;
  lastProcessCpuUsage = process.cpuUsage();
  lastProcessCpuSampleAt = now;
  if (elapsedMs <= 0) return null;
  const totalCpuMs = (usage.user + usage.system) / 1000;
  return Math.round((totalCpuMs / elapsedMs) * 1000) / 10;
}

function readAgentHealth() {
  return {
    cpuPercent: readAgentProcessCpuPercent(),
    memRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    uptimeSec: Math.round((Date.now() - agentStartedAt) / 1000),
    lastError: lastCollectionError?.message ?? null,
    lastErrorAt: lastCollectionError?.at ?? null,
  };
}

// Same rules the server enforces when a check is saved (src/lib/check-validation.ts). Re-checked here
// so a compromised or buggy server can never make the (root) agent run an option-injection or odd target.
// A leading '-' is impossible by construction: the value would otherwise be parsed as an option.
const UNIT_NAME_RE = /^[A-Za-z0-9:_.@\\][A-Za-z0-9:_.@\\-]{0,254}$/;
const CONTAINER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;
const FETCH_TIMEOUT_MS = 20_000;

/** Binaries that were looked up and do not exist (ENOENT). Absent tooling is normal (no docker, no systemd,
 * not Linux) — it is reported once at info level and is not a collector failure. */
const missingTools = new Set<string>();
const loggedOnce = new Set<string>();
function logOnce(key: string, message: string) {
  if (loggedOnce.has(key)) return;
  loggedOnce.add(key);
  console.log(JSON.stringify({ event: "collector_skipped", platform, collector: key, reason: message }));
}

type RunOptions = { maxBuffer?: number; shell?: boolean; env?: NodeJS.ProcessEnv };

async function runCommand(command: string, args: string[] = [], timeoutMs = 5_000, options: RunOptions = {}): Promise<string | null> {
  if (missingTools.has(command)) return null;
  try {
    const result = await execFileAsync(command, args, { timeout: timeoutMs, maxBuffer: options.maxBuffer ?? 512 * 1024, windowsHide: true, ...(options.shell ? { shell: true } : {}), ...(options.env ? { env: options.env } : {}) });
    return result.stdout.trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") { missingTools.add(command); return null; }
    // `systemctl is-active`/`is-enabled` exit non-zero for inactive/disabled units and still print a meaningful status to stdout.
    const stdout = (error as { stdout?: string }).stdout;
    return typeof stdout === "string" && stdout.trim().length > 0 ? stdout.trim() : null;
  }
}

/** The portable Docker build of this agent (apps/agent/Dockerfile) has no systemd/dbus of its own —
 * there's nothing for a plain `systemctl` call to talk to. Running the container with `--pid=host`
 * and setting this flag re-targets every systemctl call at the HOST's real init (PID 1) via nsenter,
 * the same trick node_exporter/netdata use for host systemd visibility from a container. Requires
 * util-linux (for nsenter) in the image and SYS_ADMIN/SYS_PTRACE capabilities — see docker-compose.yml. */
const useNsenterForSystemd = process.env.MONITOR_SYSTEMD_VIA_NSENTER === "true";

/** Same nsenter trick for any host-targeting binary (systemctl, journalctl) — see the flag's own
 * comment above for why a plain containerized call has nothing of the host's to talk to. */
function hostCommandInvocation(binary: string, args: string[]): [string, string[]] {
  if (!useNsenterForSystemd) return [binary, args];
  return ["nsenter", ["--target", "1", "--mount", "--uts", "--ipc", "--net", "--pid", "--", binary, ...args]];
}

function systemctlInvocation(args: string[]): [string, string[]] {
  return hostCommandInvocation("systemctl", args);
}

async function runSystemctl(args: string[]): Promise<string | null> {
  const [command, fullArgs] = systemctlInvocation(args);
  return runCommand(command, fullArgs);
}

/** Parses `systemctl show -p Id -p X ...` output for MANY units at once: blocks separated by a blank
 * line, each "Key=Value" per line. One process instead of one per unit per property — the previous
 * per-unit fan-out forked ~3 processes per unit every 10s (hundreds per heartbeat on a busy host). */
async function showUnits(units: string[], properties: string[]): Promise<Map<string, Record<string, string>>> {
  const out = new Map<string, Record<string, string>>();
  for (let i = 0; i < units.length; i += 60) {
    const chunk = units.slice(i, i + 60).filter((u) => UNIT_NAME_RE.test(u));
    if (chunk.length === 0) continue;
    const text = await runSystemctl(["show", ...properties.flatMap((p) => ["-p", p]), "-p", "Id", "--", ...chunk]);
    if (!text) continue;
    for (const block of text.split(/\n\s*\n/)) {
      const props: Record<string, string> = {};
      for (const line of block.split("\n")) { const eq = line.indexOf("="); if (eq > 0) props[line.slice(0, eq)] = line.slice(eq + 1); }
      if (props.Id) out.set(props.Id, props);
    }
  }
  return out;
}

/** Every unit of a type: [name, activeState]. `null` means systemctl itself failed (distinct from "no units"). */
async function listUnits(type: "service" | "timer"): Promise<Array<{ unit: string; active: string }> | null> {
  const result = await runSystemctl(["list-units", `--type=${type}`, "--all", "--no-legend", "--plain"]);
  if (result === null) return null;
  return result.split("\n").filter(Boolean)
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) => cols[0]?.endsWith(`.${type}`))
    .map((cols) => ({ unit: cols[0], active: cols[2] ?? "unknown" }));
}

type SystemdSnapshot = {
  ok: boolean;
  services: Array<{ unit: string; active: string; enabled: string | null; nRestarts: number | null }>;
  timers: Array<{ unit: string; active: string; nextRun: string | null; backingUnit: string | null; lastResult: string | null; nRestarts: number | null }>;
};

async function collectSystemd(): Promise<SystemdSnapshot> {
  // systemd exists only on Linux. Elsewhere (or on a Linux without systemctl) report an empty-but-healthy
  // inventory: collectors.systemd=true so the server neither raises an "agent cannot read systemd" alert nor
  // evaluates systemd checks against a stale list.
  if (platform !== "linux") { logOnce("systemd", `not applicable on ${platform}`); return { ok: true, services: [], timers: [] }; }
  if (missingTools.has("systemctl") && !useNsenterForSystemd) return { ok: true, services: [], timers: [] };
  const [services, timers] = await Promise.all([listUnits("service"), listUnits("timer")]);
  if (missingTools.has("systemctl") && !useNsenterForSystemd) { logOnce("systemd", "systemctl not found on this host"); return { ok: true, services: [], timers: [] }; }
  if (services === null || timers === null) return { ok: false, services: [], timers: [] };

  const [serviceProps, timerProps, unitFiles] = await Promise.all([
    showUnits(services.map((u) => u.unit), ["NRestarts"]),
    showUnits(timers.map((u) => u.unit), ["NextElapseUSecRealtime", "Unit"]),
    runSystemctl(["list-unit-files", "--type=service", "--no-legend", "--plain"]),
  ]);
  const enabledByUnit = new Map<string, string>();
  for (const line of (unitFiles ?? "").split("\n").filter(Boolean)) { const cols = line.trim().split(/\s+/); if (cols[0]) enabledByUnit.set(cols[0], cols[1] ?? "unknown"); }

  // A timer being "active" only means it's scheduled to fire — it says nothing about whether the job it
  // last triggered succeeded. Resolve the unit it activates and read that job's last result + restarts.
  const backing = [...new Set([...timerProps.values()].map((p) => p.Unit).filter(Boolean))];
  const backingProps = await showUnits(backing, ["Result", "NRestarts"]);

  return {
    ok: true,
    services: services.map(({ unit, active }) => {
      const restarts = serviceProps.get(unit)?.NRestarts;
      return { unit, active, enabled: enabledByUnit.get(unit) ?? null, nRestarts: restarts && restarts !== "[not set]" ? Number(restarts) : null };
    }),
    timers: timers.map(({ unit, active }) => {
      const props = timerProps.get(unit); const backingUnit = props?.Unit || null; const b = backingUnit ? backingProps.get(backingUnit) : undefined;
      return { unit, active, nextRun: props?.NextElapseUSecRealtime ?? null, backingUnit, lastResult: b?.Result ?? null, nRestarts: b?.NRestarts && b.NRestarts !== "[not set]" ? Number(b.NRestarts) : null };
    }),
  };
}

function parsePercent(value: string | undefined): number | null {
  if (!value) return null;
  const n = Number(value.replace("%", "").trim());
  return Number.isFinite(n) ? n : null;
}

/** Live CPU%/Mem% for running containers (a single instantaneous snapshot, not a stream). */
async function collectDockerStats(): Promise<Map<string, { cpuPercent: number | null; memPercent: number | null }>> {
  const result = await runCommand("docker", ["stats", "--no-stream", "--format", "{{.Name}}\\t{{.CPUPerc}}\\t{{.MemPerc}}"]);
  const map = new Map<string, { cpuPercent: number | null; memPercent: number | null }>();
  if (!result) return map;
  for (const line of result.split("\n").filter(Boolean)) {
    const [name, cpuStr, memStr] = line.split("\t");
    if (!name) continue;
    map.set(name, { cpuPercent: parsePercent(cpuStr), memPercent: parsePercent(memStr) });
  }
  return map;
}

/** How many times Docker has restarted each container (crash-loop signal), its short ID, and its
 * healthcheck status (empty when the image defines no HEALTHCHECK). */
async function collectDockerInspect(): Promise<Map<string, { id: string; restartCount: number; health: string | null }>> {
  const ids = await runCommand("docker", ["ps", "-a", "-q"]);
  const map = new Map<string, { id: string; restartCount: number; health: string | null }>();
  if (!ids) return map;
  const idList = ids.split("\n").filter(Boolean);
  if (idList.length === 0) return map;
  // Unlike `docker ps`/`images`/`network ls`, `docker inspect --format` does not unescape "\t" itself —
  // it needs an actual tab character in the template string.
  // `{{.State.Health.Status}}` hard-errors the whole command for any container with no
  // HEALTHCHECK defined ("map has no entry for key Health") — `with index` reads it as an
  // optional map lookup instead, so containers without one just produce an empty field.
  const result = await runCommand("docker", ["inspect", "--format", "{{.Name}}\t{{.Id}}\t{{.RestartCount}}\t{{with index .State \"Health\"}}{{.Status}}{{end}}", ...idList]);
  if (!result) return map;
  for (const line of result.split("\n").filter(Boolean)) {
    const [rawName, id, countStr, health] = line.split("\t");
    const name = rawName?.replace(/^\//, "");
    const count = Number(countStr);
    if (name) map.set(name, { id: (id ?? "").slice(0, 12), restartCount: Number.isFinite(count) ? count : 0, health: health || null });
  }
  return map;
}

/** Every container docker knows about on this host, not just ones an admin explicitly listed. */
type DockerContainer = { id: string; name: string; status: string; image: string; ports: string; health: string | null; cpuPercent: number | null; memPercent: number | null; restartCount: number | null };

/** `null` = docker itself is unavailable (distinct from "no containers"), so callers do not mistake an
 * outage of the collector for every container having disappeared. */
async function collectDocker(): Promise<DockerContainer[] | null> {
  const result = await runCommand("docker", ["ps", "-a", "--format", "{{.Names}}\\t{{.Status}}\\t{{.Image}}\\t{{.Ports}}"]);
  if (missingTools.has("docker")) { logOnce("docker", "docker is not installed on this host"); return []; }
  if (result === null) return null;
  const [stats, inspected] = await Promise.all([collectDockerStats(), collectDockerInspect()]);
  return result.split("\n").filter(Boolean).map((line) => {
    const [name, status, image, ports] = line.split("\t");
    const key = name ?? "";
    const stat = stats.get(key);
    const info = inspected.get(key);
    return {
      id: info?.id ?? "", name: key, status: status ?? "unknown", image: image ?? "", ports: ports ?? "",
      health: info?.health ?? null,
      cpuPercent: stat?.cpuPercent ?? null, memPercent: stat?.memPercent ?? null,
      restartCount: info?.restartCount ?? null,
    };
  });
}

async function collectDockerImages(): Promise<Array<{ repository: string; tag: string; size: string; createdSince: string }> | null> {
  const result = await runCommand("docker", ["images", "--format", "{{.Repository}}\\t{{.Tag}}\\t{{.Size}}\\t{{.CreatedSince}}"]);
  if (missingTools.has("docker")) return [];
  if (result === null) return null;
  return result.split("\n").filter(Boolean).map((line) => {
    const [repository, tag, size, createdSince] = line.split("\t");
    return { repository: repository ?? "", tag: tag ?? "", size: size ?? "", createdSince: createdSince ?? "" };
  });
}

async function collectDockerNetworks(): Promise<Array<{ name: string; driver: string }> | null> {
  const result = await runCommand("docker", ["network", "ls", "--format", "{{.Name}}\\t{{.Driver}}"]);
  if (missingTools.has("docker")) return [];
  if (result === null) return null;
  return result.split("\n").filter(Boolean).map((line) => {
    const [name, driver] = line.split("\t");
    return { name: name ?? "", driver: driver ?? "" };
  });
}

async function collectDockerVolumes(): Promise<Array<{ name: string; driver: string; mountpoint: string }> | null> {
  const result = await runCommand("docker", ["volume", "ls", "--format", "{{.Name}}\\t{{.Driver}}\\t{{.Mountpoint}}"]);
  if (missingTools.has("docker")) return [];
  if (result === null) return null;
  return result.split("\n").filter(Boolean).map((line) => {
    const [name, driver, mountpoint] = line.split("\t");
    return { name: name ?? "", driver: driver ?? "", mountpoint: mountpoint ?? "" };
  });
}

/** CPU % since the previous heartbeat tick, using the standard idle/total delta technique (no added delay). */
function readCpuPercent(): number | null {
  const cpus = os.cpus();
  if (cpus.length === 0) return null;
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  const previous = lastCpuSample;
  lastCpuSample = { idle, total };
  if (!previous) return null; // first tick has no delta yet
  const idleDelta = idle - previous.idle;
  const totalDelta = total - previous.total;
  if (totalDelta <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 1000) / 10));
}

async function readMemory(): Promise<{ percent: number; usedMb: number; totalMb: number } | null> {
  if (platform === "darwin") {
    // os.freemem() on macOS excludes reclaimable (inactive/purgeable) pages and overstates usage; vm_stat knows better.
    const availableMb = parseVmStatAvailableMb(await runCommand("vm_stat"));
    const total = os.totalmem();
    if (availableMb !== null && total > 0) {
      const totalMb = total / 1024 / 1024;
      const usedMb = Math.max(0, totalMb - availableMb);
      return { percent: Math.round((usedMb / totalMb) * 1000) / 10, usedMb: Math.round(usedMb), totalMb: Math.round(totalMb) };
    }
  }
  const freeOutput = platform === "linux" ? await runCommand("free", ["-b"]) : null;
  if (freeOutput) {
    const memLine = freeOutput.split("\n").find((line) => line.startsWith("Mem:"));
    if (memLine) {
      const parts = memLine.trim().split(/\s+/);
      const totalBytes = Number(parts[1]);
      const availableBytes = Number(parts[6] ?? parts[3]); // "available" column, fallback to "free"
      if (Number.isFinite(totalBytes) && totalBytes > 0 && Number.isFinite(availableBytes)) {
        const usedBytes = totalBytes - availableBytes;
        return { percent: Math.round((usedBytes / totalBytes) * 1000) / 10, usedMb: Math.round(usedBytes / 1024 / 1024), totalMb: Math.round(totalBytes / 1024 / 1024) };
      }
    }
  }
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  if (totalBytes <= 0) return null;
  return { percent: Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10, usedMb: Math.round((totalBytes - freeBytes) / 1024 / 1024), totalMb: Math.round(totalBytes / 1024 / 1024) };
}

async function readDisk(): Promise<{ percent: number; usedGb: number; totalGb: number } | null> {
  if (platform !== "linux") {
    // fs.statfs works on Windows (e.g. "C:\\") and macOS without shelling out.
    try {
      const st = await statfs(diskPath);
      const total = st.blocks * st.bsize;
      const used = (st.blocks - st.bfree) * st.bsize;
      if (!(total > 0)) return null;
      return { percent: Math.round((used / total) * 1000) / 10, usedGb: Math.round((used / 1024 ** 3) * 100) / 100, totalGb: Math.round((total / 1024 ** 3) * 100) / 100 };
    } catch { return null; }
  }
  const output = await runCommand("df", ["-kP", diskPath]);
  if (!output) return null;
  const dataLine = output.split("\n")[1];
  if (!dataLine) return null;
  const parts = dataLine.trim().split(/\s+/);
  const totalKb = Number(parts[1]);
  const usedKb = Number(parts[2]);
  if (!Number.isFinite(totalKb) || totalKb <= 0 || !Number.isFinite(usedKb)) return null;
  return { percent: Math.round((usedKb / totalKb) * 1000) / 10, usedGb: Math.round((usedKb / 1024 / 1024) * 100) / 100, totalGb: Math.round((totalKb / 1024 / 1024) * 100) / 100 };
}

async function collectResources() {
  const [memory, disk] = await Promise.all([readMemory(), readDisk()]);
  return {
    cpuPercent: readCpuPercent(),
    memPercent: memory?.percent ?? null,
    memUsedMb: memory?.usedMb ?? null,
    memTotalMb: memory?.totalMb ?? null,
    diskPercent: disk?.percent ?? null,
    diskUsedGb: disk?.usedGb ?? null,
    diskTotalGb: disk?.totalGb ?? null,
  };
}

/** Raised for HTTP 401: the server no longer accepts this credential (revoked / rotated / expired). */
class CredentialRejectedError extends Error {}

async function request(method: "GET" | "POST" | "PATCH", path: string, credential: string, body?: Record<string, unknown>) {
  const response = await fetch(`${monitorUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${credential}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (response.status === 401) throw new CredentialRejectedError(`${path} returned 401 (credential rejected)`);
  if (response.status === 409) {
    // Sequence behind the server's (e.g. the host clock stepped back): jump ahead instead of failing forever.
    const payload = await response.json().catch(() => null) as { lastSequence?: number } | null;
    if (payload?.lastSequence && payload.lastSequence >= sequence) sequence = payload.lastSequence + 1;
    throw new Error(`${path} returned 409 (sequence resynced)`);
  }
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  return response.json();
}

async function post(path: string, body: Record<string, unknown>, credential: string) {
  return request("POST", path, credential, body);
}

/** /api/agent/commands and /api/agent/logs only define PATCH (report-back), not POST — using
 * post() against them silently 405'd every single report-back, since both call sites wrap the
 * result in .catch(() => undefined). That's what actually caused the restart-loop bug: the "done"
 * report was never going to succeed regardless of timing. */
async function patch(path: string, body: Record<string, unknown>, credential: string) {
  return request("PATCH", path, credential, body);
}

type AgentCheck = { id: string; checkType: string; config: Record<string, unknown>; intervalSec?: number };

let lastGoodChecks: AgentCheck[] | null = null;

/** Falls back to the last check list that loaded, so a server blip (deploy, 502) does not stop local evaluation. */
async function getChecks(credential: string): Promise<AgentCheck[]> {
  try {
    const payload = await request("GET", "/api/agent/checks", credential) as { checks: AgentCheck[] };
    lastGoodChecks = payload.checks;
    return payload.checks;
  } catch (error) {
    if (error instanceof CredentialRejectedError || lastGoodChecks === null) throw error;
    console.error(JSON.stringify({ event: "checks_fetch_failed_using_cached", error: (error as Error).message, cached: lastGoodChecks.length }));
    return lastGoodChecks;
  }
}

type AgentCommand = { id: string; commandType: "restart_service" | "restart_container" | "restart_pm2" | "start_service" | "stop_service" | "reset_failed_service" | "daemon_reload"; target: string };

async function getCommands(credential: string): Promise<AgentCommand[]> {
  const payload = await request("GET", "/api/agent/commands", credential) as { commands: AgentCommand[] };
  return payload.commands;
}

/** Report-backs are not allowed to vanish: a failed PATCH is logged and retried on later heartbeats (the command
 * itself already ran; losing the report would leave it 'in_progress' until the server's stale-claim reclaim
 * re-queued it, i.e. a restart loop). */
type PendingReport = { path: string; body: Record<string, unknown>; attempts: number };
const pendingReports: PendingReport[] = [];

async function sendReport(path: string, body: Record<string, unknown>, credential: string) {
  try {
    await patch(path, body, credential);
  } catch (error) {
    if (error instanceof CredentialRejectedError) throw error;
    console.error(JSON.stringify({ event: "report_failed_will_retry", path, error: (error as Error).message }));
    if (pendingReports.length < 200) pendingReports.push({ path, body, attempts: 1 });
  }
}

async function flushPendingReports(credential: string) {
  const batch = pendingReports.splice(0, pendingReports.length);
  for (const report of batch) {
    try { await patch(report.path, report.body, credential); }
    catch (error) {
      if (error instanceof CredentialRejectedError) throw error;
      if (report.attempts < 10) pendingReports.push({ ...report, attempts: report.attempts + 1 });
      else console.error(JSON.stringify({ event: "report_dropped", path: report.path, error: (error as Error).message }));
    }
  }
}

async function reportCommandResult(id: string, status: "done" | "failed", resultDetail: string, credential: string) {
  await sendReport("/api/agent/commands", { id, status, resultDetail }, credential);
}

/** Manual-trigger only — the server only ever enqueues a command here in response to an admin
 * clicking "Restart" in the dashboard. The agent never decides to restart anything on its own. */
async function runRestartCommand(command: AgentCommand): Promise<string> {
  if (platform !== "linux" && isLinuxOnlyAction(command.commandType)) throw new Error(unsupportedMessage(platform, `${command.commandType} (needs systemd/PM2 on Linux)`));
  // Strict allow-list, not escaping: only these two verbs, only names that match the same patterns the
  // server validates, and "--" so the target can never be parsed as an option.
  if (command.commandType === "restart_service") {
    if (typeof command.target !== "string" || !UNIT_NAME_RE.test(command.target)) throw new Error("Refused: invalid service name");
    // Restarting ourselves kills this process before the report is sent, so the server would re-queue it forever.
    if (/^monitor-agent(\.service)?$/.test(command.target)) throw new Error("Refused: the agent cannot restart itself (use systemctl on the host)");
    const [cmd, args] = systemctlInvocation(["restart", "--", command.target]);
    await execFileAsync(cmd, args, { timeout: 20_000, maxBuffer: 512 * 1024 });
    return `Restarted ${command.target}`;
  }
  // systemd actions (agent 0.5.0+). Same strictness: fixed verbs, validated unit name, "--" before the name, never the agent itself.
  const verb = ({ start_service: "start", stop_service: "stop", reset_failed_service: "reset-failed" } as Record<string, string | undefined>)[command.commandType];
  if (verb) {
    if (typeof command.target !== "string" || !UNIT_NAME_RE.test(command.target)) throw new Error("Refused: invalid service name");
    if (/^monitor-agent(\.service)?$/.test(command.target)) throw new Error("Refused: the agent cannot control itself (use systemctl on the host)");
    const [cmd, args] = systemctlInvocation([verb, "--", command.target]);
    await execFileAsync(cmd, args, { timeout: 30_000, maxBuffer: 512 * 1024 });
    return `${verb === "reset-failed" ? "Reset failed state of" : verb === "start" ? "Started" : "Stopped"} ${command.target}`;
  }
  if (command.commandType === "daemon_reload") {
    if (command.target !== "systemd") throw new Error("Refused: daemon-reload takes no target");
    const [cmd, args] = systemctlInvocation(["daemon-reload"]);
    await execFileAsync(cmd, args, { timeout: 30_000, maxBuffer: 512 * 1024 });
    return "Reloaded systemd (daemon-reload)";
  }
  if (command.commandType === "restart_container") {
    if (typeof command.target !== "string" || !CONTAINER_NAME_RE.test(command.target)) throw new Error("Refused: invalid container name");
    await execFileAsync("docker", ["restart", "--", command.target], { timeout: 20_000, maxBuffer: 512 * 1024 });
    return `Restarted container ${command.target}`;
  }
  if (command.commandType === "restart_pm2") {
    const t = parsePm2Target(command.target);
    if (!t) throw new Error("Refused: invalid PM2 target");
    const inv = await pm2Invocation(t.owner, `restart ${t.name}`);
    if (!inv) throw new Error("pm2 was not found for that user");
    const [pcmd, pargs] = inv;
    await execFileAsync(pcmd, pargs, { timeout: 30_000, maxBuffer: 512 * 1024 });
    return `Restarted PM2 process ${command.target}`;
  }
  throw new Error("Refused: unsupported command type");
}

async function processCommands(credential: string) {
  const commands = await getCommands(credential);
  for (const command of commands) {
    try {
      const resultDetail = await runRestartCommand(command);
      await reportCommandResult(command.id, "done", resultDetail, credential);
      console.log(JSON.stringify({ event: "command_done", commandType: command.commandType, target: command.target }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Command failed";
      await reportCommandResult(command.id, "failed", message.slice(0, 2000), credential);
      console.error(JSON.stringify({ event: "command_failed", commandType: command.commandType, target: command.target, error: message }));
    }
  }
}

type LogRequest = { id: string; targetType: "systemd_service" | "systemd_timer" | "docker_container" | "pm2_process"; target: string; lines: number };

async function getLogRequests(credential: string): Promise<LogRequest[]> {
  const payload = await request("GET", "/api/agent/logs", credential) as { requests: LogRequest[] };
  return payload.requests;
}

async function reportLogResult(id: string, status: "done" | "failed", logText: string, credential: string) {
  await sendReport("/api/agent/logs", { id, status, logText }, credential);
}

async function processLogRequests(credential: string) {
  const requests = await getLogRequests(credential);
  for (const request of requests) {
    try {
      const text = await fetchLogs(request.targetType, request.target, request.lines);
      await reportLogResult(request.id, "done", text.slice(-50_000), credential);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not fetch logs";
      await reportLogResult(request.id, "failed", message.slice(0, 2000), credential);
    }
  }
}

// Matches the "Crash-looping" threshold shown on the Docker Containers page — a container or
// service that has restarted this many times looks unstable even in the instant it reports "up".
const RESTART_LOOP_THRESHOLD = 3;
const FAILURE_LOG_LINES = 25;
const LOG_FETCH_TIMEOUT_MS = 8_000;
const LOG_FETCH_MAX_BUFFER = 1024 * 1024;

/** Pulls the real log tail for a unit/container — journalctl for systemd, `docker logs` for
 * containers. Used both for on-demand "live" log requests from the dashboard and to snapshot a
 * few lines into check_results at the moment something fails (see collectResults below), so the
 * failure context survives even after the live journal/log buffer has moved on. */
async function fetchLogs(targetType: "systemd_service" | "systemd_timer" | "docker_container" | "pm2_process", target: string, lines: number): Promise<string> {
  if (platform !== "linux" && isLinuxOnlyAction(targetType)) throw new Error(unsupportedMessage(platform, `${targetType} logs (needs systemd/PM2 on Linux)`));
  const boundedLines = Math.min(Math.max(Math.trunc(lines) || 100, 1), 500);
  if (targetType === "pm2_process") {
    const t = parsePm2Target(target);
    if (!t) throw new Error("Refused: invalid log target");
    const inv = await pm2Invocation(t.owner, `logs ${t.name} --lines ${boundedLines} --nostream --raw`);
    if (!inv) throw new Error("pm2 was not found for that user");
    const [pcmd, pargs] = inv;
    const presult = await execFileAsync(pcmd, pargs, { timeout: LOG_FETCH_TIMEOUT_MS * 2, maxBuffer: LOG_FETCH_MAX_BUFFER });
    return `${presult.stdout}${presult.stderr}`.trim();
  }
  if (targetType === "docker_container" ? !CONTAINER_NAME_RE.test(target) : !UNIT_NAME_RE.test(target)) throw new Error("Refused: invalid log target");
  if (targetType === "docker_container") {
    const result = await execFileAsync("docker", ["logs", "--tail", String(boundedLines), "--timestamps", "--", target], { timeout: LOG_FETCH_TIMEOUT_MS, maxBuffer: LOG_FETCH_MAX_BUFFER });
    return `${result.stdout}${result.stderr}`.trim();
  }
  const [cmd, args] = hostCommandInvocation("journalctl", [`--unit=${target}`, "-n", String(boundedLines), "--no-pager", "-o", "short-iso", "--utc"]);
  const result = await execFileAsync(cmd, args, { timeout: LOG_FETCH_TIMEOUT_MS, maxBuffer: LOG_FETCH_MAX_BUFFER });
  return result.stdout.trim();
}

async function recentLogLinesOnFailure(checkType: "systemd_service" | "systemd_timer" | "docker_container" | "pm2_process", target: string): Promise<string[] | undefined> {
  try {
    const text = await fetchLogs(checkType, target, FAILURE_LOG_LINES);
    if (!text) return undefined;
    // Bounded: long journal lines (JSON logs, tracebacks) must never push a failing result over the server's size limit.
    const lines = text.split("\n").slice(-FAILURE_LOG_LINES).map((l) => (l.length > 300 ? `${l.slice(0, 300)}…` : l));
    while (lines.join("\n").length > 6000 && lines.length > 1) lines.shift();
    return lines;
  } catch {
    return undefined;
  }
}

// Posting a fresh "still ok" result for every agent-evaluated check on every ~10s heartbeat is
// what bloated check_results to 1.6M+ rows. This keeps full-cadence posting for the first few
// samples after any transition — comfortably covering the default failure/recovery threshold of
// 2 — so alerting stays fast, then throttles to the check's own configured interval (never below
// MIN_STEADY_MS) once a status has clearly settled. Both ok and fail use the same cadence once
// settled, so uptime%'s count(ok)/count(total) ratio stays proportionally correct.
const FULL_CADENCE_POSTS = 4;
const MIN_STEADY_MS = 30_000;
const DEFAULT_STEADY_MS = 60_000;
const checkTrackState = new Map<string, { status: "ok" | "fail"; consecutivePosts: number; lastPostedAt: number }>();

/** Decides whether this result should be sent. It does NOT record anything: the throttle state advances only in
 * commitPosted() after the server accepted the post. (Advancing it before the post meant a single 502 suppressed
 * the next sample for up to a minute, delaying detection.) */
function shouldPostResult(checkId: string, status: "ok" | "fail", intervalSec?: number): boolean {
  const now = Date.now();
  const steadyMs = intervalSec && intervalSec > 0 ? Math.max(MIN_STEADY_MS, intervalSec * 1000) : DEFAULT_STEADY_MS;
  const previous = checkTrackState.get(checkId);
  if (!previous || previous.status !== status) return true;
  if (previous.consecutivePosts < FULL_CADENCE_POSTS) return true;
  return now - previous.lastPostedAt >= steadyMs;
}

function commitPosted(checkId: string, status: "ok" | "fail") {
  const previous = checkTrackState.get(checkId);
  const now = Date.now();
  if (!previous || previous.status !== status) checkTrackState.set(checkId, { status, consecutivePosts: 1, lastPostedAt: now });
  else checkTrackState.set(checkId, { status, consecutivePosts: previous.consecutivePosts + 1, lastPostedAt: now });
}

type Pm2Owner = { owner: string; ok: boolean; processes: Pm2Process[]; skipped: number };
type Pm2Snapshot = { ok: boolean; owners: Pm2Owner[] };
type HostInventory = ReturnType<typeof collectHostInventory>;
type Snapshot = { systemd: SystemdSnapshot; docker: DockerContainer[] | null; pm2: Pm2Snapshot; host: HostInventory };

/** PM2 runs one daemon per user. Find users that have a ~/.pm2 (via /hostfs when containerised) and ask each one's
 * PM2 for its process list as that user. A user whose PM2 cannot be queried is reported ok:false so the server leaves
 * that user's inventory alone instead of deleting it. */
async function discoverPm2Owners(): Promise<string[] | null> {
  if (platform !== "linux") {
    // Windows/macOS: PM2 is queried for the OS user the agent itself runs as (other users' PM2 daemons cannot be reached
    // without per-user impersonation). The user name becomes the PM2 "owner" shown in the dashboard.
    if (platform === "other") { logOnce("pm2", `PM2 collection is not supported on platform ${platform}`); return []; }
    let user: string | null = null;
    try { user = os.userInfo().username; } catch { /* no passwd entry: fall back to "local" */ }
    return [pm2OwnerFor(user)];
  }
  const root = existsSync("/hostfs/home") ? "/hostfs" : "";
  try {
    const owners = new Set<string>();
    for (const entry of await readdir(`${root}/home`, { withFileTypes: true })) {
      if (entry.isDirectory() && PM2_OWNER_RE.test(entry.name) && existsSync(`${root}/home/${entry.name}/.pm2`)) owners.add(entry.name);
    }
    if (existsSync(`${root}/root/.pm2`)) owners.add("root");
    return [...owners];
  } catch { return null; }
}

/** Finds the pm2 binary for an owner (host paths; when containerised we look through /hostfs but report the host path). */
async function findPm2Binary(owner: string): Promise<string | null> {
  const root = existsSync("/hostfs/home") ? "/hostfs" : "";
  const home = owner === "root" ? "/root" : `/home/${owner}`;
  let versions: string[] = [];
  try { versions = await readdir(`${root}${home}/.nvm/versions/node`); } catch { /* no nvm */ }
  for (const candidate of pm2Candidates(home, versions)) if (existsSync(`${root}${candidate}`)) return candidate;
  return null;
}

/** [command, args] that runs `pm2 <args>` as <owner> on the HOST (direct when native, via nsenter when containerised). */
async function pm2Invocation(owner: string, args: string): Promise<[string, string[]] | null> {
  const bin = await findPm2Binary(owner);
  const shell = bin ? buildPm2Shell(bin, args) : null;
  return shell ? hostCommandInvocation("runuser", ["-l", owner, "-c", shell]) : null;
}

/** PATH for the local `pm2` lookup: a launchd/Windows-service environment lacks the user's npm/Homebrew directories. */
function pm2Env(): NodeJS.ProcessEnv {
  const extra = platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : platform === "win32" && process.env.APPDATA ? [`${process.env.APPDATA}\npm`] : [];
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  const sep = platform === "win32" ? ";" : ":";
  return { ...process.env, [key]: [process.env[key], ...extra].filter(Boolean).join(sep) };
}

/** `pm2 jlist` for the agent's own user. On Windows pm2 is a .cmd shim, which Node can only spawn through a shell; the
 * command line is a fixed literal, so nothing user-controlled reaches the shell. */
function runLocalPm2Jlist(): Promise<string | null> {
  return runCommand("pm2", ["jlist"], 15_000, { shell: platform === "win32", env: pm2Env(), maxBuffer: 4 * 1024 * 1024 });
}

const restartHistory = new Map<string, Array<{ t: number; restarts: number }>>();

async function collectPm2(): Promise<Pm2Snapshot> {
  const owners = await discoverPm2Owners();
  if (owners === null) return { ok: false, owners: [] };
  const out: Pm2Owner[] = [];
  for (const owner of owners) {
    const output = platform === "linux" ? await (async () => { const inv = await pm2Invocation(owner, "jlist"); return inv ? runCommand(inv[0], inv[1], 15_000) : null; })() : await runLocalPm2Jlist();
    const parsed = output === null ? null : parsePm2Jlist(owner, output);
    if (parsed === null) {
      if (platform !== "linux") logOnce("pm2", "pm2 is not installed (or not on the agent user's PATH) or its daemon is not running; PM2 not collected");
      // pm2 not installed for that user / daemon not running / unparseable: nothing to report for them, and not a failure
      // of the collector as such — but do not claim "no processes" if the command itself failed to run at all.
      out.push({ owner, ok: false, processes: [], skipped: 0 });
      continue;
    }
    const now = Date.now();
    for (const p of parsed.processes) {
      const key = pm2Target(owner, p.name);
      const history = (restartHistory.get(key) ?? []).filter((h) => now - h.t <= 10 * 60_000);
      history.push({ t: now, restarts: p.restarts });
      restartHistory.set(key, history);
    }
    out.push({ owner, ok: true, processes: parsed.processes, skipped: parsed.skipped });
  }
  return { ok: true, owners: out };
}

// ---- Host inventory (services / processes / tasks / volumes / ports / network) --------------------------------------
// Every collector is optional: a missing tool or a failure yields ok:false (the server then keeps the stored rows) and
// is logged once at info level. Slow ones are cached so they never slow the ~10s heartbeat down.
type Section<T> = { ok: boolean; items: T[] };
const sectionCache = new Map<string, { at: number; value: unknown }>();
const inFlight = new Map<string, Promise<unknown>>();

/** Stale-while-revalidate: slow collectors (PowerShell can take many seconds) refresh in the background and the heartbeat
 * always gets the latest finished value immediately; `undefined` until the very first refresh has completed. */
function cachedSection<T>(key: string, ttlMs: number, fn: () => Promise<Section<T> | null>): Section<T> | null | undefined {
  const hit = sectionCache.get(key);
  if ((!hit || Date.now() - hit.at >= ttlMs) && !inFlight.has(key)) {
    const p = fn().catch((error: Error) => {
      console.error(JSON.stringify({ event: "collector_failed", collector: key, error: error.message }));
      return { ok: false, items: [] } as Section<T>;
    }).then((value) => { sectionCache.set(key, { at: Date.now(), value }); inFlight.delete(key); });
    inFlight.set(key, p);
  }
  return hit ? (hit.value as Section<T> | null) : undefined;
}

const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];
const runPowerShell = (script: string, timeoutMs: number) => runCommand("powershell.exe", [...POWERSHELL_ARGS, script], timeoutMs, { maxBuffer: 8 * 1024 * 1024 });
const section = <T,>(items: T[] | null): Section<T> => (items === null ? { ok: false, items: [] } : { ok: true, items });

function collectHostServices() {
  return cachedSection<HostService>("host-services", 30_000, async () => {
    if (platform === "win32") {
      const items = parseWindowsServices(await runPowerShell(WIN_SERVICES_SCRIPT, 30_000));
      if (items === null) logOnce("windows-services", "Get-Service returned no parsable output");
      return section(items);
    }
    if (platform === "darwin") {
      // `launchctl list` shows the domain of the agent's own user (system daemons when the agent runs as root).
      const items = parseLaunchctlList(await runCommand("launchctl", ["list"], 15_000, { maxBuffer: 4 * 1024 * 1024 }));
      if (items === null) logOnce("launchd", "launchctl list returned no parsable output");
      return section(items);
    }
    return null; // Linux: systemd is the service inventory
  });
}

const previousCpuSeconds = new Map<number, number>();
let previousProcessSampleAt = 0;
function collectTopProcesses() {
  return cachedSection<TopProcess>("top-processes", 8_000, async () => {
    let procs: RawProcess[] | null;
    if (platform === "win32") {
      procs = parseWindowsProcesses(await runPowerShell(WIN_PROCESSES_SCRIPT, 20_000));
      if (procs) {
        const now = Date.now();
        applyCpuDeltas(procs, previousCpuSeconds, previousProcessSampleAt ? (now - previousProcessSampleAt) / 1000 : 0, os.cpus().length);
        previousProcessSampleAt = now;
      }
    } else if (platform === "linux" || platform === "darwin") {
      procs = parsePs(await runCommand("ps", ["-axo", "pid=,pcpu=,rss=,comm="], 8_000, { maxBuffer: 4 * 1024 * 1024 }));
    } else return null;
    if (procs === null) { logOnce("processes", "process list unavailable (ps / Get-Process failed or unsupported flags)"); return section(null); }
    return section(rankProcesses(procs, MAX_PROCESSES));
  });
}

function collectScheduledTasks() {
  return cachedSection<ScheduledTask>("scheduled-tasks", 120_000, async () => {
    if (platform === "win32") {
      const items = parseWindowsTasks(await runPowerShell(WIN_TASKS_SCRIPT, 60_000));
      if (items === null) logOnce("scheduled-tasks", "Get-ScheduledTask returned no parsable output");
      return section(items);
    }
    if (platform === "linux" || platform === "darwin") {
      const out = await runCommand("crontab", ["-l"], 5_000); // exit 1 + empty stdout = "no crontab for user": an empty, healthy list
      if (missingTools.has("crontab")) { logOnce("cron", "crontab is not installed"); return section(null); }
      return section(parseCrontab(out));
    }
    return null;
  });
}

function collectVolumes() {
  return cachedSection<Volume>("volumes", 60_000, async () => {
    if (platform === "win32") return section(parseWindowsVolumes(await runPowerShell(WIN_VOLUMES_SCRIPT, 20_000)));
    if (platform === "linux" || platform === "darwin") return section(parseDf(await runCommand("df", ["-kP"], 10_000, { maxBuffer: 2 * 1024 * 1024 })));
    return null;
  });
}

function collectListeningPorts() {
  return cachedSection<ListeningPort>("listening-ports", 60_000, async () => {
    if (platform === "win32") return section(parseWindowsPorts(await runPowerShell(WIN_PORTS_SCRIPT, 30_000)));
    if (platform === "darwin") {
      const items = parseLsofListen(await runCommand("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], 15_000, { maxBuffer: 4 * 1024 * 1024 }));
      if (missingTools.has("lsof")) logOnce("listening-ports", "lsof is not installed");
      return section(items);
    }
    if (platform === "linux") {
      const items = parseSs(await runCommand("ss", ["-H", "-ltnp"], 10_000, { maxBuffer: 2 * 1024 * 1024 }));
      if (missingTools.has("ss")) logOnce("listening-ports", "ss (iproute2) is not installed");
      return section(items);
    }
    return null;
  });
}

type NetRate = { name: string; rxBps: number | null; txBps: number | null };
const previousNet = new Map<string, { rx: number; tx: number }>();
let previousNetAt = 0;
function collectNetwork() {
  return cachedSection<NetRate>("network", platform === "linux" ? 9_000 : 20_000, async () => {
    let counters;
    if (platform === "linux") counters = parseProcNetDev(await readFile("/proc/net/dev", "utf8").catch(() => null));
    else if (platform === "darwin") counters = parseNetstatIb(await runCommand("netstat", ["-ibn"], 8_000, { maxBuffer: 2 * 1024 * 1024 }));
    else if (platform === "win32") counters = parseWindowsNet(await runPowerShell(WIN_NET_SCRIPT, 20_000));
    else return null;
    if (counters === null) { logOnce("network", "interface counters unavailable"); return section(null); }
    const now = Date.now();
    const rates = throughput(previousNet, counters, previousNetAt ? (now - previousNetAt) / 1000 : 0);
    previousNetAt = now;
    return section(rates);
  });
}

/** All host-inventory sections for one heartbeat. A section that does not apply to this OS is omitted (older servers
 * ignore the whole field). */
function collectHostInventory() {
  const [services, topProcesses, scheduledTasks, volumes, listeningPorts, network] = [
    collectHostServices(), collectTopProcesses(), collectScheduledTasks(), collectVolumes(), collectListeningPorts(), collectNetwork(),
  ];
  const uptimeSec = Math.round(os.uptime());
  return {
    services: services ? { kind: platform === "win32" ? "windows_service" : "launchd_job", ...services } : undefined,
    topProcesses: topProcesses ?? undefined,
    scheduledTasks: scheduledTasks ?? undefined,
    volumes: volumes ?? undefined,
    listeningPorts: listeningPorts ?? undefined,
    network: network ?? undefined,
    system: { uptimeSec, bootTime: new Date(Date.now() - uptimeSec * 1000).toISOString() },
  };
}

type OutgoingResult = { checkId: string; status: "ok" | "fail" | "unknown"; detail: Record<string, unknown>; idempotencyKey: string; agentTimestamp: string };

/** A missing unit/container is a FAIL ("expected to exist, doesn't") — never silence. If the collector itself
 * failed (systemctl/docker unavailable) we post nothing: that says nothing about the target, and the
 * heartbeat's own agentHealth.lastError surfaces the collector problem instead. */
let hostServiceIndex: { source: unknown; map: Map<string, HostService> } | null = null;
function hostServicesByName(snapshot: Snapshot): Map<string, HostService> {
  const items = snapshot.host.services?.items ?? [];
  if (hostServiceIndex?.source !== items) hostServiceIndex = { source: items, map: new Map(items.map((i) => [i.name, i] as const)) };
  return hostServiceIndex.map;
}

async function collectResults(credential: string, snapshot: Snapshot, checks: AgentCheck[]) {
  const systemdServices = new Map(snapshot.systemd.services.map((item) => [item.unit, item] as const));
  const systemdTimers = new Map(snapshot.systemd.timers.map((item) => [item.unit, item] as const));
  const dockerContainers = new Map((snapshot.docker ?? []).map((item) => [item.name, item] as const));
  const timestamp = new Date().toISOString();

  const results = (await Promise.all(checks.map(async (check): Promise<OutgoingResult[]> => {
    const target = typeof check.config.unit === "string" ? check.config.unit : typeof check.config.container === "string" ? check.config.container : "";
    const key = `${sequence}:${check.id}`;
    const emit = async (status: "ok" | "fail", detail: Record<string, unknown>, logTarget?: { type: "systemd_service" | "systemd_timer" | "docker_container" | "pm2_process"; name: string }): Promise<OutgoingResult[]> => {
      if (!shouldPostResult(check.id, status, check.intervalSec)) return [];
      const recentLogs = status === "fail" && logTarget ? await recentLogLinesOnFailure(logTarget.type, logTarget.name) : undefined;
      return [{ checkId: check.id, status, detail: { target, ...detail, ...(recentLogs ? { recentLogs } : {}) }, idempotencyKey: key, agentTimestamp: timestamp }];
    };

    if (check.checkType === "systemd_service") {
      if (!snapshot.systemd.ok) return [];
      const info = systemdServices.get(target);
      if (!info) return emit("fail", { state: "not-found", reason: "unit is not loaded on this host" });
      const crashLooping = info.nRestarts != null && info.nRestarts >= RESTART_LOOP_THRESHOLD;
      return emit(info.active === "active" && !crashLooping ? "ok" : "fail", { state: info.active, restarts: info.nRestarts, crashLooping }, { type: "systemd_service", name: target });
    }

    if (check.checkType === "systemd_timer") {
      if (!snapshot.systemd.ok) return [];
      const info = systemdTimers.get(target);
      if (!info) return emit("fail", { state: "not-found", reason: "timer is not loaded on this host" });
      const lastRunFailed = Boolean(info.lastResult && info.lastResult !== "success");
      const crashLooping = info.nRestarts != null && info.nRestarts >= RESTART_LOOP_THRESHOLD;
      return emit(info.active === "active" && !lastRunFailed && !crashLooping ? "ok" : "fail", { state: info.active, lastResult: info.lastResult, restarts: info.nRestarts, crashLooping }, { type: "systemd_timer", name: target });
    }

    if (check.checkType === "docker_container") {
      if (snapshot.docker === null) return [];
      const info = dockerContainers.get(target);
      if (!info) return emit("fail", { state: "not-found", reason: "container does not exist on this host" });
      const running = info.status.startsWith("Up") || info.status.startsWith("running");
      const crashLooping = info.restartCount != null && info.restartCount >= RESTART_LOOP_THRESHOLD;
      return emit(running && !crashLooping ? "ok" : "fail", { state: info.status, restarts: info.restartCount, crashLooping }, { type: "docker_container", name: target });
    }

    if (check.checkType === "pm2_process") {
      if (!snapshot.pm2.ok) return [];
      const owner = typeof check.config.owner === "string" ? check.config.owner : "";
      const name = typeof check.config.name === "string" ? check.config.name : "";
      const ownerSnap = snapshot.pm2.owners.find((o) => o.owner === owner);
      if (!ownerSnap || !ownerSnap.ok) return []; // cannot tell: say nothing rather than guess
      const p = ownerSnap.processes.find((x) => x.name === name);
      const label = pm2Target(owner, name);
      if (!p) return emit("fail", { state: "not-found", reason: "no such PM2 process for this user", pm2: label });
      const loops = recentRestarts(restartHistory.get(label) ?? [], Date.now());
      const crashLooping = loops >= RESTART_LOOP_THRESHOLD;
      return emit(p.status === "online" && !crashLooping ? "ok" : "fail", { pm2: label, state: p.status, restarts: p.restarts, restartsLast5min: loops, crashLooping }, { type: "pm2_process", name: label });
    }

    if (check.checkType === "windows_service" || check.checkType === "launchd_job") {
      const kind = check.checkType;
      const svc = snapshot.host.services;
      if (!svc || !svc.ok || svc.kind !== kind) return []; // inventory unavailable (or wrong OS): say nothing rather than guess
      const name = typeof (kind === "windows_service" ? check.config.service : check.config.label) === "string" ? String(kind === "windows_service" ? check.config.service : check.config.label) : "";
      const info = hostServicesByName(snapshot).get(name);
      const t = { target: name };
      if (!info) return emit("fail", { ...t, state: "not-found", reason: kind === "windows_service" ? "service is not installed on this host" : "job is not loaded in launchd" });
      return emit(info.state === "running" ? "ok" : "fail", { ...t, state: info.state, startType: info.startType, pid: info.pid, lastExit: info.lastExit });
    }

    return [];
  }))).flat();

  // /api/agent/results caps each request at 500 results — send in smaller chunks.
  const RESULTS_BATCH_SIZE = 100;
  for (let i = 0; i < results.length; i += RESULTS_BATCH_SIZE) {
    const batch = results.slice(i, i + RESULTS_BATCH_SIZE);
    if (batch.length === 0) continue;
    const reply = await post("/api/agent/results", { sequence, results: batch }, credential) as { accepted?: string[]; skipped?: string[] };
    // Only treat a result as delivered if the server says it stored it (accepted) or already had it (skipped); a
    // rejected item is retried on the next heartbeat instead of silently marked as posted.
    const delivered = new Set([...(reply.accepted ?? []), ...(reply.skipped ?? [])]);
    for (const item of batch) if (item.status !== "unknown" && delivered.has(item.checkId)) commitPosted(item.checkId, item.status);
  }
}

async function enroll(): Promise<string> {
  if (!enrollmentToken) throw new Error("No credential found and MONITOR_ENROLLMENT_TOKEN is not set");
  const response = await fetch(`${monitorUrl}/api/agent/enroll`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: enrollmentToken, agentVersion }), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Enrollment failed with ${response.status}`);
  const payload = await response.json() as { credential: string };
  // The credential is only ever delivered once: persist it atomically and privately (dir 0700, file 0600,
  // written to a temp file then renamed) so a crash mid-write cannot leave a truncated or world-readable file.
  await persistCredential(payload.credential);
  return payload.credential;
}

async function persistCredential(value: string) {
  await mkdir(dirname(credentialPath), { recursive: true, mode: 0o700 });
  const temp = `${credentialPath}.${process.pid}.tmp`;
  await writeFile(temp, value, { mode: 0o600 });
  await rename(temp, credentialPath);
}

const ROTATE_WHEN_WITHIN_MS = 30 * 86400_000;
let currentCredential = "";
let lastRotationAttemptAt = 0;
const ROTATION_RETRY_MS = 60 * 60_000; // a failing rotation is retried hourly, never every heartbeat (each attempt mints a credential)

/** Short-lived credentials: when ours has no expiry or expires soon, swap it for a fresh one. The new value is
 * written to disk BEFORE it is used; the server keeps the old one valid for 24h in case the response is lost. */
async function maybeRotateCredential(credentialExpiresAt: string | null | undefined) {
  const expiresMs = credentialExpiresAt ? Date.parse(credentialExpiresAt) : null;
  if (expiresMs !== null && expiresMs - Date.now() > ROTATE_WHEN_WITHIN_MS) return;
  if (Date.now() - lastRotationAttemptAt < ROTATION_RETRY_MS) return;
  lastRotationAttemptAt = Date.now();
  try {
    // Prove the new credential can be persisted BEFORE asking the server to mint one (an unwritable path would
    // otherwise create an unusable credential on every attempt and lock the agent out when the old one expires).
    await mkdir(dirname(credentialPath), { recursive: true, mode: 0o700 });
    await writeFile(`${credentialPath}.probe`, "", { mode: 0o600 });
    await rename(`${credentialPath}.probe`, `${credentialPath}.probe2`);
    await rm(`${credentialPath}.probe2`, { force: true });
    const payload = await post("/api/agent/rotate", {}, currentCredential) as { credential?: string };
    if (!payload.credential) return;
    await persistCredential(payload.credential);
    currentCredential = payload.credential;
    console.log(JSON.stringify({ event: "credential_rotated" }));
  } catch (error) {
    console.error(JSON.stringify({ event: "credential_rotation_failed", error: (error as Error).message }));
  }
}

async function loadCredential(): Promise<string> {
  try { const value = (await readFile(credentialPath, "utf8")).trim(); if (value) return value; } catch { /* fall through to enrollment */ }
  return enroll();
}

let cachedOsName: string | null = null;
/** Readable OS string for servers.os, e.g. "Windows 11 Pro 10.0.26300", "macOS 14.5", "Ubuntu 22.04.4 LTS (Linux 5.15.0)". Cached: it does not change between heartbeats. */
async function readOsName(): Promise<string> {
  if (cachedOsName) return cachedOsName;
  let osRelease: string | null = null; let macVersion: string | null = null;
  try {
    if (platform === "linux") osRelease = await readFile("/hostfs/etc/os-release", "utf8").catch(() => readFile("/etc/os-release", "utf8")).catch(() => null);
    if (platform === "darwin") macVersion = await runCommand("sw_vers", ["-productVersion"]);
  } catch { /* fall back to os.type()/release() */ }
  cachedOsName = formatOsName({ platform, type: os.type(), release: os.release(), version: typeof os.version === "function" ? os.version() : "", osRelease, macVersion });
  return cachedOsName;
}

async function sendHeartbeat() {
  const credential = currentCredential;
  sequence += 1;
  const resources = await collectResources();
  // One snapshot per cycle, shared by the heartbeat payload and the check evaluation.
  const snapshot: Snapshot = { systemd: await collectSystemd(), docker: await collectDocker(), pm2: await collectPm2(), host: collectHostInventory() };
  if (snapshot.systemd.ok && snapshot.docker !== null) lastCollectionError = null; // recovered: stop reporting a stale error
  if (!snapshot.systemd.ok) lastCollectionError = { message: "systemctl unavailable: systemd checks not evaluated", at: new Date().toISOString() };
  else if (snapshot.docker === null) lastCollectionError = { message: "docker unavailable: container checks not evaluated", at: new Date().toISOString() };
  const [images, networks, volumes] = await Promise.all([collectDockerImages(), collectDockerNetworks(), collectDockerVolumes()]);
  const heartbeatReply = await post("/api/agent/heartbeat", {
    sequence, agentVersion, hostname: os.hostname(),
    os: await readOsName(),
    // systemd: null = "not applicable on this OS" (the server treats only an explicit false as a failed collector).
    collectors: { systemd: platform === "linux" ? snapshot.systemd.ok : null, hostServices: snapshot.host.services?.ok ?? null, docker: snapshot.docker !== null, pm2: snapshot.pm2.ok, dockerInventory: images !== null && networks !== null && volumes !== null },
    systemd: snapshot.systemd,
    platform,
    hostInventory: snapshot.host,
    pm2: snapshot.pm2.owners.map((o) => ({ owner: o.owner, ok: o.ok, processes: o.processes })),
    docker: snapshot.docker ?? [],
    dockerImages: images ?? [],
    dockerNetworks: networks ?? [],
    dockerVolumes: volumes ?? [],
    resources,
    agentHealth: readAgentHealth(),
    ...(statsdActive ? { metrics: statsdAggregator.drain() } : {}), // optional StatsD aggregate; older servers ignore the field
  }, credential) as { credentialExpiresAt?: string | null; heartbeatIntervalSec?: number };
  // The dashboard owns the health-check frequency (Servers -> Configuration); adopt it unless pinned locally.
  if (!intervalPinnedByEnv && Number.isFinite(heartbeatReply.heartbeatIntervalSec) && (heartbeatReply.heartbeatIntervalSec as number) >= 10 && (heartbeatReply.heartbeatIntervalSec as number) <= 3600) {
    heartbeatIntervalMs = Math.min(heartbeatReply.heartbeatIntervalSec as number, 300) * 1000;
  }
  await maybeRotateCredential(heartbeatReply.credentialExpiresAt);
  const checks = await getChecks(credential);
  await collectResults(credential, snapshot, checks);
  await flushPendingReports(credential);
  await processCommands(credential).catch((error: Error) => { if (error instanceof CredentialRejectedError) throw error; console.error(JSON.stringify({ event: "commands_poll_error", error: error.message })); });
  await processLogRequests(credential).catch((error: Error) => { if (error instanceof CredentialRejectedError) throw error; console.error(JSON.stringify({ event: "logs_poll_error", error: error.message })); });
  console.log(JSON.stringify({ event: "heartbeat", sequence, hostname: os.hostname(), checks: checks.length, at: new Date().toISOString() }));
}

function recordHeartbeatError(error: Error) {
  lastCollectionError = { message: error.message, at: new Date().toISOString() };
  console.error(JSON.stringify({ event: error instanceof CredentialRejectedError ? "credential_rejected" : "heartbeat_error", error: error.message }));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Self-rescheduling loop: the next heartbeat starts only after the previous one finished, so slow
 * host commands can never pile up overlapping runs (each forking its own batch of processes). */
let statsdActive = false;

async function main() {
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(monitorUrl);
  if (!monitorUrl.startsWith("https://") && !isLocal && process.env.MONITOR_ALLOW_INSECURE_HTTP !== "true") {
    throw new Error("MONITOR_URL must be https:// (the agent sends a bearer credential). Set MONITOR_ALLOW_INSECURE_HTTP=true only for a trusted lab network.");
  }
  currentCredential = await loadCredential();
  statsdActive = startStatsd() !== null;
  let failures = 0;
  for (;;) {
    const started = Date.now();
    try {
      await sendHeartbeat();
      failures = 0;
    } catch (error) {
      failures += 1;
      recordHeartbeatError(error as Error);
      // The server was removed and re-created (or the credential revoked): our credential is dead. If a fresh enrollment
      // token is configured, use it instead of retrying the dead credential forever.
      if (error instanceof CredentialRejectedError && enrollmentToken) {
        try { currentCredential = await enroll(); failures = 0; console.log(JSON.stringify({ event: "re_enrolled" })); }
        catch (enrollError) { console.error(JSON.stringify({ event: "re_enroll_failed", error: (enrollError as Error).message })); }
      }
    }
    // Back off while failing (cap 60s; a rejected credential will not fix itself, so don't hammer the API).
    const interval = failures === 0 ? heartbeatIntervalMs : Math.min(60_000, heartbeatIntervalMs * 2 ** Math.min(failures, 4));
    await sleep(Math.max(1_000, interval - (Date.now() - started)));
  }
}

process.on("unhandledRejection", (reason) => { console.error(JSON.stringify({ event: "unhandled_rejection", error: String(reason) })); process.exit(1); });

main().catch((error: Error) => {
  console.error(JSON.stringify({ event: "agent_start_error", error: error.message }));
  process.exitCode = 1;
});
