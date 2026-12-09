// Pure platform helpers (no I/O) so they can be unit-tested. The agent was written for Linux; these pick the
// per-OS defaults and produce the readable OS string that goes into servers.os (the heartbeat route stores
// body.os as a plain string, max 255 chars).
import path from "node:path";

export type AgentPlatform = "linux" | "win32" | "darwin" | "other";

export function normalizePlatform(p: string): AgentPlatform {
  return p === "linux" || p === "win32" || p === "darwin" ? p : "other";
}

export function platformLabel(p: AgentPlatform): string {
  return ({ linux: "Linux", win32: "Windows", darwin: "macOS", other: "this platform" } as const)[p];
}

type Env = Record<string, string | undefined>;

/** Where the credential lives when MONITOR_CREDENTIAL_PATH is not set. */
export function defaultCredentialPath(platform: AgentPlatform, env: Env, opts: { isRoot: boolean; homedir: string }): string {
  if (platform === "win32") {
    const base = env.ProgramData || env.PROGRAMDATA || "C:\\ProgramData";
    return path.win32.join(base, "monitor-agent", "credential");
  }
  if (platform === "darwin") {
    return opts.isRoot
      ? "/Library/Application Support/monitor-agent/credential"
      : path.posix.join(opts.homedir, "Library", "Application Support", "monitor-agent", "credential");
  }
  if (platform === "linux" || opts.isRoot) return "/var/lib/monitor-agent/credential";
  return path.posix.join(opts.homedir, ".monitor-agent", "credential");
}

/** The filesystem whose usage is reported as "disk". */
export function defaultDiskPath(platform: AgentPlatform, env: Env): string {
  if (platform === "win32") {
    const drive = (env.SystemDrive || env.SYSTEMDRIVE || "C:").replace(/[\\/]+$/, "");
    return `${drive}\\`;
  }
  return "/";
}

/** Linux /etc/os-release -> "Ubuntu 22.04.4 LTS" (PRETTY_NAME), else NAME + VERSION_ID. */
export function parseOsRelease(text: string | null): string | null {
  if (!text) return null;
  const vars: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  if (vars.PRETTY_NAME) return vars.PRETTY_NAME;
  if (vars.NAME) return [vars.NAME, vars.VERSION_ID].filter(Boolean).join(" ");
  return null;
}

export type OsInfoInput = {
  platform: AgentPlatform;
  type: string;        // os.type()
  release: string;     // os.release()
  version: string;     // os.version()
  osRelease?: string | null;   // contents of /etc/os-release (linux)
  macVersion?: string | null;  // `sw_vers -productVersion` (darwin)
  winCaption?: string | null;  // optional friendly Windows caption
};

/** Readable OS description, e.g. "Windows 11 Pro 10.0.26300", "macOS 14.5", "Ubuntu 22.04.4 LTS (Linux 5.15.0)". */
export function formatOsName(i: OsInfoInput): string {
  let out: string;
  if (i.platform === "win32") {
    // Node's os.version() is already "Windows 11 Pro" on modern Node; guard against it being empty/odd.
    const name = (i.winCaption || i.version || "Windows").replace(/^Microsoft\s+/i, "").trim();
    out = name.includes(i.release) ? name : `${name} ${i.release}`;
  } else if (i.platform === "darwin") {
    out = i.macVersion ? `macOS ${i.macVersion.trim()}` : `macOS (Darwin ${i.release})`;
  } else if (i.platform === "linux") {
    const distro = parseOsRelease(i.osRelease ?? null);
    out = distro ? `${distro} (Linux ${i.release})` : `${i.type} ${i.release}`;
  } else {
    out = `${i.type} ${i.release}`;
  }
  return out.slice(0, 255);
}

/** Parses `vm_stat` output into MB of memory the OS can reclaim without swapping (free + inactive + speculative +
 * purgeable). Returns null if it does not look like vm_stat output. */
export function parseVmStatAvailableMb(text: string | null): number | null {
  if (!text) return null;
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;
  const pages = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)\\.`, "m").exec(text)?.[1] ?? 0);
  const available = pages("Pages free") + pages("Pages inactive") + pages("Pages speculative") + pages("Pages purgeable");
  return (available * pageSize) / 1024 / 1024;
}

/** Message used when a dashboard command / log request targets something this OS cannot do. */
export function unsupportedMessage(platform: AgentPlatform, what: string): string {
  return `Not supported on ${platformLabel(platform)}: ${what}`;
}

/** Command/log types that need Linux tooling (systemd, runuser/pm2 under /home). Docker works anywhere docker exists. */
export function isLinuxOnlyAction(type: string): boolean {
  return /^(restart_service|start_service|stop_service|reset_failed_service|daemon_reload|restart_pm2|systemd_service|systemd_timer|pm2_process)$/.test(type);
}
