// Pure PM2 helpers (no I/O) so they can be unit-tested. PM2 keeps one daemon PER USER (~/.pm2), so everything is
// keyed by (owner, name). Owner and process names are strictly validated: they end up in a `runuser -l <owner> -c
// "pm2 restart <name>"` command line, so only boring characters are ever accepted (no shell metacharacters, no leading '-').
export const PM2_OWNER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
export const PM2_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

export type Pm2Process = {
  owner: string; name: string; pmId: number | null; pid: number | null; status: string;
  restarts: number; unstableRestarts: number; startedAt: number | null; cpuPercent: number | null; memoryBytes: number | null; execMode: string | null;
};

export function pm2Target(owner: string, name: string): string { return `${owner}:${name}`; }

export function parsePm2Target(target: unknown): { owner: string; name: string } | null {
  if (typeof target !== "string") return null;
  const i = target.indexOf(":");
  if (i < 1) return null;
  const owner = target.slice(0, i), name = target.slice(i + 1);
  return PM2_OWNER_RE.test(owner) && PM2_NAME_RE.test(name) ? { owner, name } : null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** `pm2 jlist` prints JSON but login shells / PM2 itself may print warnings first: take the JSON array only.
 * Returns null when no JSON array can be found (distinct from [] = "PM2 has no processes"). */
export function parsePm2Jlist(owner: string, text: string | null): { processes: Pm2Process[]; skipped: number } | null {
  if (text === null) return null;
  const start = text.search(/\[\s*(\{|\])/);
  if (start === -1) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(text.slice(start, text.lastIndexOf("]") + 1)); } catch { return null; }
  if (!Array.isArray(parsed)) return null;
  const processes: Pm2Process[] = []; let skipped = 0;
  for (const raw of parsed as Array<Record<string, unknown>>) {
    const name = typeof raw?.name === "string" ? raw.name : "";
    if (!PM2_NAME_RE.test(name)) { skipped += 1; continue; }
    const env = (raw.pm2_env ?? {}) as Record<string, unknown>;
    const monit = (raw.monit ?? {}) as Record<string, unknown>;
    processes.push({
      owner, name, pmId: num(raw.pm_id), pid: num(raw.pid) && (raw.pid as number) > 0 ? (raw.pid as number) : null,
      status: typeof env.status === "string" ? env.status.slice(0, 30) : "unknown",
      restarts: num(env.restart_time) ?? 0, unstableRestarts: num(env.unstable_restarts) ?? 0,
      startedAt: num(env.pm_uptime), cpuPercent: num(monit.cpu), memoryBytes: num(monit.memory),
      execMode: typeof env.exec_mode === "string" ? env.exec_mode.slice(0, 30) : null,
    });
  }
  return { processes, skipped };
}

/** Restarts that happened inside the window, from a short history of (time, cumulative restart count) samples. */
export function recentRestarts(history: Array<{ t: number; restarts: number }>, now: number, windowMs = 5 * 60_000): number {
  const inWindow = history.filter((h) => now - h.t <= windowMs);
  if (inWindow.length === 0) return 0;
  return Math.max(0, inWindow[inWindow.length - 1].restarts - Math.min(...inWindow.map((h) => h.restarts)));
}

const SAFE_PATH_RE = /^\/[A-Za-z0-9/_.@+-]+$/;

/** The shell snippet that runs one PM2 command as the owner. PM2 is usually installed through nvm, which a
 * non-interactive login shell does not load, so `pm2` is invoked by absolute path with its own bin dir (where `node`
 * lives) put first on PATH. `args` must already be validated (jlist | restart <name> | logs <name> ...). Returns null
 * if the path is not made of boring characters, so nothing odd ever reaches a shell. */
export function buildPm2Shell(binPath: string, args: string): string | null {
  if (!SAFE_PATH_RE.test(binPath) || binPath.includes("..")) return null;
  const binDir = binPath.slice(0, binPath.lastIndexOf("/")) || "/";
  return `PATH='${binDir}':"$PATH" '${binPath}' ${args}`;
}

/** Candidate pm2 locations for an owner, most specific first (nvm versions newest-first handled by the caller). */
export function pm2Candidates(home: string, nvmVersions: string[]): string[] {
  const versions = [...nvmVersions].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return [
    ...versions.map((v) => `${home}/.nvm/versions/node/${v}/bin/pm2`),
    `${home}/.npm-global/bin/pm2`, `${home}/.local/bin/pm2`, `${home}/.volta/bin/pm2`, `${home}/bin/pm2`,
    "/usr/local/bin/pm2", "/usr/bin/pm2",
  ];
}
