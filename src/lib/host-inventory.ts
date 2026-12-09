// Validation of the heartbeat's `hostInventory` field (agent 0.7.0+). Pure (no DB) so it is unit-testable. Everything the
// agent sends is untrusted: sizes are capped, strings truncated, numbers coerced, malformed rows dropped. A section is
// returned as `null` when the agent did not send it OR said its collector failed (ok !== true): the route then leaves the
// stored rows alone instead of pruning them.
export const HOST_LIMITS = { services: 500, processes: 50, tasks: 300, volumes: 64, ports: 300, interfaces: 32 } as const;

export const HOST_SERVICE_KINDS = ["windows_service", "launchd_job"] as const;
export type HostServiceKindValue = (typeof HOST_SERVICE_KINDS)[number];
export const WINDOWS_SERVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.$@()#+-]{0,254}$/;
export const LAUNCHD_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9_.@:+-]{0,254}$/;

export type HostServiceRow = { name: string; displayName: string | null; state: string; startType: string | null; pid: number | null; lastExit: number | null };
export type ProcessRow = { pid: number; name: string; cpuPercent: number | null; memMb: number | null };
export type TaskRow = { kind: "windows_task" | "cron"; name: string; state: string; lastRun: string | null; lastResult: number | null; nextRun: string | null };
export type VolumeRow = { mount: string; label: string | null; fsType: string | null; totalGb: number; usedGb: number; percent: number };
export type PortRow = { address: string; port: number; processName: string | null; pid: number | null };
export type NetRow = { name: string; rxBps: number | null; txBps: number | null };

export type HostInventory = {
  services: { kind: HostServiceKindValue; items: HostServiceRow[] } | null;
  topProcesses: ProcessRow[] | null;
  scheduledTasks: TaskRow[] | null;
  volumes: VolumeRow[] | null;
  listeningPorts: PortRow[] | null;
  network: NetRow[] | null;
  system: { bootTime: string | null; uptimeSec: number | null } | null;
};

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const s = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const i32 = (v: unknown): number | null => { const x = n(v); return x === null || Math.abs(x) > 2_147_483_647 ? null : Math.trunc(x); };
const iso = (v: unknown): string | null => { if (typeof v !== "string") return null; const t = Date.parse(v); return Number.isFinite(t) && t > Date.UTC(2000, 0, 1) && t < Date.now() + 10 * 365 * 86_400_000 ? new Date(t).toISOString() : null; };
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** The items of a `{ok, items}` section, or null when it is absent, not ok, or malformed. */
function items(raw: unknown, max: number): Array<Record<string, unknown>> | null {
  const sec = obj(raw);
  if (!sec || sec.ok !== true || !Array.isArray(sec.items)) return null;
  return sec.items.slice(0, max).map(obj).filter((x): x is Record<string, unknown> => x !== null);
}

export function parseHostInventory(input: unknown): HostInventory {
  const root = obj(input) ?? {};
  const out: HostInventory = { services: null, topProcesses: null, scheduledTasks: null, volumes: null, listeningPorts: null, network: null, system: null };

  const svcSection = obj(root.services);
  const kind = HOST_SERVICE_KINDS.find((k) => k === svcSection?.kind);
  const svcItems = kind ? items(root.services, HOST_LIMITS.services) : null;
  if (kind && svcItems) {
    const re = kind === "windows_service" ? WINDOWS_SERVICE_NAME_RE : LAUNCHD_LABEL_RE;
    const seen = new Set<string>();
    const rows: HostServiceRow[] = [];
    for (const x of svcItems) {
      const name = s(x.name, 255);
      if (!name || !re.test(name) || seen.has(name)) continue; // invalid names could never become a check: not stored either
      seen.add(name);
      rows.push({ name, displayName: s(x.displayName, 255), state: s(x.state, 40) ?? "unknown", startType: s(x.startType, 40), pid: i32(x.pid), lastExit: i32(x.lastExit) });
    }
    out.services = { kind, items: rows };
  }

  const procs = items(root.topProcesses, HOST_LIMITS.processes);
  if (procs) {
    out.topProcesses = procs.flatMap((x): ProcessRow[] => {
      const pid = i32(x.pid); const name = s(x.name, 120);
      if (pid === null || pid < 0 || !name) return [];
      const cpu = n(x.cpuPercent); const mem = n(x.memMb);
      return [{ pid, name, cpuPercent: cpu === null ? null : clamp(cpu, 0, 100_000), memMb: mem === null ? null : clamp(mem, 0, 1e9) }];
    });
  }

  const tasks = items(root.scheduledTasks, HOST_LIMITS.tasks);
  if (tasks) {
    const seen = new Set<string>();
    out.scheduledTasks = tasks.flatMap((x): TaskRow[] => {
      const name = s(x.name, 255);
      const kind2 = x.kind === "windows_task" || x.kind === "cron" ? x.kind : null;
      if (!name || !kind2 || seen.has(`${kind2}\0${name}`)) return [];
      seen.add(`${kind2}\0${name}`);
      const result = n(x.lastResult);
      return [{ kind: kind2, name, state: s(x.state, 30) ?? "unknown", lastRun: iso(x.lastRun), lastResult: result === null ? null : Math.trunc(clamp(result, -9e15, 9e15)), nextRun: iso(x.nextRun) }];
    });
  }

  const vols = items(root.volumes, HOST_LIMITS.volumes);
  if (vols) {
    const seen = new Set<string>();
    out.volumes = vols.flatMap((x): VolumeRow[] => {
      const mount = s(x.mount, 255); const total = n(x.totalGb); const used = n(x.usedGb); const pct = n(x.percent);
      if (!mount || seen.has(mount) || total === null || total <= 0 || used === null || pct === null) return [];
      seen.add(mount);
      return [{ mount, label: s(x.label, 120), fsType: s(x.fsType, 30), totalGb: clamp(total, 0, 1e9), usedGb: clamp(used, 0, 1e9), percent: clamp(pct, 0, 100) }];
    });
  }

  const ports = items(root.listeningPorts, HOST_LIMITS.ports);
  if (ports) {
    const seen = new Set<string>();
    out.listeningPorts = ports.flatMap((x): PortRow[] => {
      const port = i32(x.port); const address = s(x.address, 64);
      if (port === null || port < 1 || port > 65535 || !address || seen.has(`${address}:${port}`)) return [];
      seen.add(`${address}:${port}`);
      const pid = i32(x.pid);
      return [{ address, port, processName: s(x.processName, 120), pid: pid !== null && pid > 0 ? pid : null }];
    });
  }

  const net = items(root.network, HOST_LIMITS.interfaces);
  if (net) {
    const seen = new Set<string>();
    out.network = net.flatMap((x): NetRow[] => {
      const name = s(x.name, 60);
      if (!name || seen.has(name)) return [];
      seen.add(name);
      const rx = n(x.rxBps); const tx = n(x.txBps);
      return [{ name, rxBps: rx === null ? null : clamp(rx, 0, 1e12), txBps: tx === null ? null : clamp(tx, 0, 1e12) }];
    });
  }

  const sys = obj(root.system);
  if (sys) {
    const up = n(sys.uptimeSec);
    out.system = { bootTime: iso(sys.bootTime), uptimeSec: up === null ? null : Math.trunc(clamp(up, 0, 1e10)) };
  }
  return out;
}
