// Pure parsers (no I/O) for the cross-platform host inventory: Windows services, macOS launchd jobs, top processes,
// scheduled tasks / cron, volumes, listening ports and network counters. Every parser tolerates garbage (returns []
// or null, never throws) and every list is capped so a huge host can never produce an oversized heartbeat.
import path from "node:path";

export const MAX_SERVICES = 500;
export const MAX_PROCESSES = 50;
export const MAX_TASKS = 300;
export const MAX_VOLUMES = 64;
export const MAX_PORTS = 300;
export const MAX_INTERFACES = 32;

export type HostServiceKind = "windows_service" | "launchd_job";
export type HostService = { kind: HostServiceKind; name: string; displayName: string | null; state: string; startType: string | null; pid: number | null; lastExit: number | null };
export type TopProcess = { pid: number; name: string; cpuPercent: number | null; memMb: number | null };
export type ScheduledTask = { kind: "windows_task" | "cron"; name: string; state: string; lastRun: string | null; lastResult: number | null; nextRun: string | null };
export type Volume = { mount: string; label: string | null; fsType: string | null; totalGb: number; usedGb: number; percent: number };
export type ListeningPort = { proto: "tcp"; address: string; port: number; processName: string | null; pid: number | null };
export type NetCounter = { name: string; rxBytes: number; txBytes: number };

const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : null);
const round = (n: number, digits = 1) => { const f = 10 ** digits; return Math.round(n * f) / f; };

/** PowerShell may prefix a BOM or print warnings before the JSON: slice from the first [ or { to the last ] or }. */
export function extractJson(raw: string | null): unknown | null {
  if (!raw) return null;
  const s = raw.replace(/^﻿/, "");
  const start = s.search(/[[{]/);
  const end = Math.max(s.lastIndexOf("]"), s.lastIndexOf("}"));
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

/** ConvertTo-Json collapses a one-element array to a bare object: always give back an array. */
function asArray(v: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(v)) return v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null);
  if (v && typeof v === "object") return [v as Record<string, unknown>];
  return [];
}

// ---- Windows services -------------------------------------------------------------------------------------------

// System.ServiceProcess.ServiceControllerStatus / ServiceStartMode, in case ConvertTo-Json emitted the enum number.
const WIN_STATUS: Record<number, string> = { 1: "stopped", 2: "start_pending", 3: "stop_pending", 4: "running", 5: "continue_pending", 6: "pause_pending", 7: "paused" };
const WIN_START: Record<number, string> = { 0: "boot", 1: "system", 2: "automatic", 3: "manual", 4: "disabled" };

/** PowerShell: one call, JSON out, enums rendered as strings. Run with `-NoProfile -NonInteractive -Command`. */
export const WIN_SERVICES_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "ConvertTo-Json -Compress -InputObject @(Get-Service | ForEach-Object { [pscustomobject]@{ Name=$_.Name; DisplayName=$_.DisplayName; Status=[string]$_.Status; StartType=[string]$_.StartType } })";

export function parseWindowsServices(raw: string | null): HostService[] | null {
  const json = extractJson(raw);
  if (json === null) return null;
  const out: HostService[] = [];
  const seen = new Set<string>();
  for (const r of asArray(json)) {
    const name = text(r.Name, 255);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const st = typeof r.Status === "number" ? WIN_STATUS[r.Status] : text(r.Status, 40)?.toLowerCase().replace(/\s+/g, "_");
    const start = typeof r.StartType === "number" ? WIN_START[r.StartType] : text(r.StartType, 40)?.toLowerCase();
    out.push({ kind: "windows_service", name, displayName: text(r.DisplayName, 255), state: st ?? "unknown", startType: start ?? null, pid: null, lastExit: null });
    if (out.length >= MAX_SERVICES) break;
  }
  return out;
}

// ---- macOS launchd ----------------------------------------------------------------------------------------------

/** `launchctl list`: header "PID\tStatus\tLabel", then "<pid|-> <status> <label>" per job (tab separated).
 * state: running (has a PID), failed (no PID and a non-zero last exit status), stopped (loaded, not running, exit 0). */
export function parseLaunchctlList(raw: string | null): HostService[] | null {
  if (!raw) return null;
  const lines = raw.split(/\r?\n/);
  if (!lines.some((l) => /^PID\s+Status\s+Label/i.test(l.trim()))) return null;
  const out: HostService[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const m = /^(-|\d+)\s+(-?\d+)\s+(\S.*?)\s*$/.exec(line.trim());
    if (!m) continue;
    const label = m[3].slice(0, 255);
    if (seen.has(label)) continue;
    seen.add(label);
    const pid = m[1] === "-" ? null : Number(m[1]);
    const exit = Number(m[2]);
    out.push({ kind: "launchd_job", name: label, displayName: null, state: pid !== null ? "running" : exit !== 0 ? "failed" : "stopped", startType: null, pid, lastExit: exit });
    if (out.length >= MAX_SERVICES) break;
  }
  return out;
}

// ---- Processes --------------------------------------------------------------------------------------------------

/** Windows: every process with cumulative CPU seconds and working set; the agent turns CPU seconds into a % between
 * two samples (see rankProcesses). */
export const WIN_PROCESSES_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "ConvertTo-Json -Compress -InputObject @(Get-Process | ForEach-Object { [pscustomobject]@{ Id=$_.Id; Name=$_.ProcessName; Cpu=$_.CPU; Ws=$_.WorkingSet64 } })";

export type RawProcess = { pid: number; name: string; cpuSeconds: number | null; cpuPercent: number | null; memBytes: number | null };

export function parseWindowsProcesses(raw: string | null): RawProcess[] | null {
  const json = extractJson(raw);
  if (json === null) return null;
  const out: RawProcess[] = [];
  for (const r of asArray(json)) {
    const pid = num(r.Id); const name = text(r.Name, 120);
    if (pid === null || pid < 0 || !name) continue;
    out.push({ pid, name, cpuSeconds: num(r.Cpu), cpuPercent: null, memBytes: num(r.Ws) });
  }
  return out;
}

/** `ps -axo pid=,pcpu=,rss=,comm=` (macOS and Linux). pcpu there is the lifetime average, which is what ps offers
 * portably; rss is KiB. comm may be a full path on macOS: keep the basename. */
export function parsePs(raw: string | null): RawProcess[] | null {
  if (!raw) return null;
  const out: RawProcess[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+(?:[.,]\d+)?)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const name = path.posix.basename(m[4]).slice(0, 120);
    if (!name) continue;
    out.push({ pid: Number(m[1]), name, cpuSeconds: null, cpuPercent: Number(m[2].replace(",", ".")), memBytes: Number(m[3]) * 1024 });
  }
  return out.length > 0 ? out : null;
}

/** Windows CPU% from two cumulative-CPU samples: delta(cpuSeconds) / (elapsed * logical cores). Mutates `previous`. */
export function applyCpuDeltas(procs: RawProcess[], previous: Map<number, number>, elapsedSec: number, cores: number): void {
  const next = new Map<number, number>();
  for (const p of procs) {
    if (p.cpuSeconds === null) continue;
    const before = previous.get(p.pid);
    if (before !== undefined && elapsedSec > 0 && p.cpuSeconds >= before) p.cpuPercent = Math.min(100, round(((p.cpuSeconds - before) / (elapsedSec * Math.max(1, cores))) * 100));
    next.set(p.pid, p.cpuSeconds);
  }
  previous.clear();
  for (const [k, v] of next) previous.set(k, v);
}

/** Bounded top-N: the busiest by CPU first, then the biggest by memory to fill the list. */
export function rankProcesses(procs: RawProcess[], limit = MAX_PROCESSES): TopProcess[] {
  const byCpu = [...procs].filter((p) => (p.cpuPercent ?? 0) > 0).sort((a, b) => (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0));
  const picked = new Map<number, RawProcess>();
  for (const p of byCpu.slice(0, Math.ceil(limit * 0.6))) picked.set(p.pid, p);
  for (const p of [...procs].sort((a, b) => (b.memBytes ?? 0) - (a.memBytes ?? 0))) {
    if (picked.size >= limit) break;
    if (!picked.has(p.pid)) picked.set(p.pid, p);
  }
  return [...picked.values()]
    .sort((a, b) => (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1) || (b.memBytes ?? 0) - (a.memBytes ?? 0))
    .map((p) => ({ pid: p.pid, name: p.name, cpuPercent: p.cpuPercent, memMb: p.memBytes === null ? null : round(p.memBytes / 1024 / 1024) }));
}

// ---- Scheduled tasks / cron -------------------------------------------------------------------------------------

/** Non-Microsoft scheduled tasks (the hundreds of stock \Microsoft\Windows tasks are noise). Dates are rendered as
 * ISO strings in PowerShell: ConvertTo-Json on 5.1 would otherwise emit "\/Date(..)\/". */
export const WIN_TASKS_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "$iso={param($d) if($d -and $d.Year -gt 2000){$d.ToUniversalTime().ToString('o')}else{$null}};" +
  "$rows=foreach($t in (Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\\Microsoft\\*' })){ $i=Get-ScheduledTaskInfo -InputObject $t -ErrorAction SilentlyContinue;" +
  "[pscustomobject]@{ Name=($t.TaskPath+$t.TaskName); State=[string]$t.State; LastRun=(& $iso $i.LastRunTime); LastResult=$i.LastTaskResult; NextRun=(& $iso $i.NextRunTime) } };" +
  "ConvertTo-Json -Compress -InputObject @($rows)";

/** Task Scheduler "result" codes 0x41300-0x41306 (267008-267014) are statuses (ready/running/not yet run), not failures. */
export function isTaskResultFailure(code: number | null): boolean {
  if (code === null || code === 0) return false;
  return !(code >= 0x41300 && code <= 0x41306);
}

export function parseWindowsTasks(raw: string | null): ScheduledTask[] | null {
  const json = extractJson(raw);
  if (json === null) return null;
  const out: ScheduledTask[] = [];
  const seen = new Set<string>();
  for (const r of asArray(json)) {
    const name = text(r.Name, 255);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ kind: "windows_task", name, state: (text(r.State, 30) ?? "unknown").toLowerCase(), lastRun: text(r.LastRun, 40), lastResult: num(r.LastResult), nextRun: text(r.NextRun, 40) });
    if (out.length >= MAX_TASKS) break;
  }
  return out;
}

/** `crontab -l` of the agent's user: one entry per schedule line (environment assignments and comments skipped). */
export function parseCrontab(raw: string | null): ScheduledTask[] {
  if (!raw) return [];
  const out: ScheduledTask[] = []; const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const l = line.trim();
    if (!l || l.startsWith("#") || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(l)) continue;
    if (!/^(@\w+|\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+\S/.test(l)) continue;
    const name = l.replace(/\s+/g, " ").slice(0, 255);
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ kind: "cron", name, state: "scheduled", lastRun: null, lastResult: null, nextRun: null });
    if (out.length >= MAX_TASKS) break;
  }
  return out;
}

// ---- Volumes ----------------------------------------------------------------------------------------------------

export const WIN_VOLUMES_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [pscustomobject]@{ Id=$_.DeviceID; Label=$_.VolumeName; Fs=$_.FileSystem; Size=[double]$_.Size; Free=[double]$_.FreeSpace } })";

const gb = (bytes: number) => round(bytes / 1024 ** 3, 2);

export function parseWindowsVolumes(raw: string | null): Volume[] | null {
  const json = extractJson(raw);
  if (json === null) return null;
  const out: Volume[] = [];
  for (const r of asArray(json)) {
    const id = text(r.Id, 255); const size = num(r.Size); const free = num(r.Free);
    if (!id || size === null || size <= 0 || free === null) continue;
    out.push({ mount: `${id}\\`, label: text(r.Label, 120), fsType: text(r.Fs, 30), totalGb: gb(size), usedGb: gb(size - free), percent: round(((size - free) / size) * 100) });
    if (out.length >= MAX_VOLUMES) break;
  }
  return out;
}

// Real, user-relevant filesystems only: pseudo mounts, container layers, snaps and macOS firmlink helper volumes are noise.
const SKIP_MOUNT = /^(\/dev(\/|$)|\/proc|\/sys|\/run(\/|$)|\/snap\/|\/var\/lib\/(docker|containers|kubelet)\/|\/System\/Volumes\/(VM|Preboot|Update|iSCPreboot|xarts|Hardware)|\/Library\/Developer\/CoreSimulator\/|\/private\/var\/vm)/;

/** `df -kP` (Linux + macOS). Keeps /dev/* devices, network mounts (host:/path) and "/" itself. */
export function parseDf(raw: string | null): Volume[] | null {
  if (!raw) return null;
  const out: Volume[] = []; const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/).slice(1)) {
    const m = /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(\/.*)$/.exec(line.trim());
    if (!m) continue;
    const [, fs, total, used, , , mount] = m;
    const device = fs.startsWith("/dev/") || /^[^/\s]+:\//.test(fs) || /^\/\//.test(fs);
    if (!(device || mount === "/") || SKIP_MOUNT.test(mount) || fs.startsWith("/dev/loop")) continue;
    const totalKb = Number(total); const usedKb = Number(used);
    if (!(totalKb > 0) || seen.has(mount)) continue;
    seen.add(mount);
    out.push({ mount: mount.slice(0, 255), label: null, fsType: null, totalGb: round(totalKb / 1024 / 1024, 2), usedGb: round(usedKb / 1024 / 1024, 2), percent: round((usedKb / totalKb) * 100) });
    if (out.length >= MAX_VOLUMES) break;
  }
  return out;
}

// ---- Listening ports --------------------------------------------------------------------------------------------

function splitHostPort(s: string): { address: string; port: number } | null {
  const m = /^(.*):(\d{1,5})$/.exec(s.trim());
  if (!m) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { address: m[1].replace(/^\[|\]$/g, "").replace(/%.*$/, "") || "*", port };
}

/** `ss -H -ltnp` (Linux). The users:(("name",pid=1,fd=3)) column is only present for processes the agent may inspect. */
export function parseSs(raw: string | null): ListeningPort[] | null {
  if (raw === null) return null;
  const out: ListeningPort[] = []; const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5 || cols[0] !== "LISTEN") continue;
    const hp = splitHostPort(cols[3]); if (!hp) continue;
    const proc = /users:\(\("([^"]*)",pid=(\d+)/.exec(line);
    const key = `${hp.address}:${hp.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ proto: "tcp", ...hp, processName: proc ? proc[1].slice(0, 120) : null, pid: proc ? Number(proc[2]) : null });
    if (out.length >= MAX_PORTS) break;
  }
  return out;
}

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpcn` (macOS): p<pid>, c<command>, then one n<addr:port> per listening socket. */
export function parseLsofListen(raw: string | null): ListeningPort[] | null {
  if (raw === null) return null;
  const out: ListeningPort[] = []; const seen = new Set<string>();
  let pid: number | null = null; let cmd: string | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const tag = line[0]; const value = line.slice(1);
    if (tag === "p") { pid = Number(value) || null; cmd = null; }
    else if (tag === "c") cmd = value.slice(0, 120) || null;
    else if (tag === "n") {
      const hp = splitHostPort(value.replace(/\s*\(LISTEN\)$/, "")); if (!hp) continue;
      const key = `${hp.address}:${hp.port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ proto: "tcp", ...hp, processName: cmd, pid });
      if (out.length >= MAX_PORTS) break;
    }
  }
  return out;
}

export const WIN_PORTS_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "$names=@{};Get-Process | ForEach-Object { $names[[int]$_.Id]=$_.ProcessName };" +
  "ConvertTo-Json -Compress -InputObject @(Get-NetTCPConnection -State Listen | ForEach-Object { [pscustomobject]@{ Addr=$_.LocalAddress; Port=$_.LocalPort; Pid=$_.OwningProcess; Proc=$names[[int]$_.OwningProcess] } })";

export function parseWindowsPorts(raw: string | null): ListeningPort[] | null {
  const json = extractJson(raw);
  if (json === null) return null;
  const out: ListeningPort[] = []; const seen = new Set<string>();
  for (const r of asArray(json)) {
    const port = num(r.Port); const address = text(r.Addr, 64);
    if (port === null || port < 1 || port > 65535 || !address) continue;
    const key = `${address}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const pid = num(r.Pid);
    out.push({ proto: "tcp", address: address.replace(/%.*$/, ""), port, processName: text(r.Proc, 120), pid: pid !== null && pid > 0 ? pid : null });
    if (out.length >= MAX_PORTS) break;
  }
  return out;
}

// ---- Network counters -------------------------------------------------------------------------------------------

/** /proc/net/dev (Linux). Loopback excluded. */
export function parseProcNetDev(raw: string | null): NetCounter[] | null {
  if (!raw) return null;
  const out: NetCounter[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = /^\s*([^:\s]+):\s*(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+(\d+)/.exec(line);
    if (!m || m[1] === "lo") continue;
    out.push({ name: m[1].slice(0, 60), rxBytes: Number(m[2]), txBytes: Number(m[3]) });
    if (out.length >= MAX_INTERFACES) break;
  }
  return out;
}

/** `netstat -ibn` (macOS): the <Link#N> row of each interface holds its byte counters. Header gives the column order. */
export function parseNetstatIb(raw: string | null): NetCounter[] | null {
  if (!raw) return null;
  const lines = raw.split(/\r?\n/);
  const header = lines[0]?.trim().split(/\s+/) ?? [];
  const iIn = header.indexOf("Ibytes"); const iOut = header.indexOf("Obytes");
  if (iIn < 0 || iOut < 0) return null;
  const out: NetCounter[] = []; const seen = new Set<string>();
  for (const line of lines.slice(1)) {
    const cols = line.trim().split(/\s+/);
    const name = cols[0]?.replace(/\*$/, "");
    if (!name || !/^<Link#\d+>$/.test(cols[2] ?? "") || /^(lo\d+|gif\d+|stf\d+|awdl\d+|llw\d+|utun\d+|ap\d+|anpi\d+|bridge\d+)$/.test(name) || seen.has(name)) continue;
    // Rows without an address column have one fewer field, shifting every later column left by one.
    const shift = cols.length < header.length ? 1 : 0;
    const rx = Number(cols[iIn - shift]); const tx = Number(cols[iOut - shift]);
    if (!Number.isFinite(rx) || !Number.isFinite(tx)) continue;
    seen.add(name);
    out.push({ name: name.slice(0, 60), rxBytes: rx, txBytes: tx });
    if (out.length >= MAX_INTERFACES) break;
  }
  return out;
}

export const WIN_NET_SCRIPT =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "ConvertTo-Json -Compress -InputObject @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' } | Get-NetAdapterStatistics | ForEach-Object { [pscustomobject]@{ Name=$_.Name; Rx=[double]$_.ReceivedBytes; Tx=[double]$_.SentBytes } })";

export function parseWindowsNet(raw: string | null): NetCounter[] | null {
  const json = extractJson(raw);
  if (json === null) return null;
  const out: NetCounter[] = [];
  for (const r of asArray(json)) {
    const name = text(r.Name, 60); const rx = num(r.Rx); const tx = num(r.Tx);
    if (!name || rx === null || tx === null) continue;
    out.push({ name, rxBytes: rx, txBytes: tx });
    if (out.length >= MAX_INTERFACES) break;
  }
  return out;
}

/** Bytes/second per interface from two counter samples; a counter that went backwards (reset / reboot) yields null. */
export function throughput(prev: Map<string, { rx: number; tx: number }>, current: NetCounter[], elapsedSec: number): Array<{ name: string; rxBps: number | null; txBps: number | null }> {
  const out = current.map((c) => {
    const p = prev.get(c.name);
    const ok = p !== undefined && elapsedSec > 0 && c.rxBytes >= p.rx && c.txBytes >= p.tx;
    return { name: c.name, rxBps: ok ? Math.round((c.rxBytes - p.rx) / elapsedSec) : null, txBps: ok ? Math.round((c.txBytes - p.tx) / elapsedSec) : null };
  });
  prev.clear();
  for (const c of current) prev.set(c.name, { rx: c.rxBytes, tx: c.txBytes });
  return out;
}

/** Valid, collision-free PM2 "owner" for the agent's OS user on Windows/macOS (the server requires /^[a-z_][a-z0-9_-]{0,31}$/). */
export function pm2OwnerFor(username: string | null | undefined): string {
  const cleaned = (username ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^[^a-z_]+/, "").slice(0, 32);
  return cleaned || "local";
}
