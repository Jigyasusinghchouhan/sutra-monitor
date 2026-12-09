// Commands an admin can send to a server's agent. Pure data + helpers shared by the API, the dashboard and the tests.

export type CommandType =
  | "restart_service" | "restart_container" | "restart_pm2"
  | "start_service" | "stop_service" | "reset_failed_service" | "daemon_reload";

export const RESTART_COMMANDS: readonly CommandType[] = ["restart_service", "restart_container", "restart_pm2"];
/** The systemd actions added in agent 0.5.0. */
export const SERVICE_ACTIONS: readonly CommandType[] = ["start_service", "stop_service", "reset_failed_service", "daemon_reload"];
export const ALL_COMMANDS: readonly CommandType[] = [...RESTART_COMMANDS, ...SERVICE_ACTIONS];
export const MIN_AGENT_FOR_SERVICE_ACTIONS = "0.5.0";
/** daemon-reload applies to the whole host, so its target is this fixed word. */
export const DAEMON_RELOAD_TARGET = "systemd";

export const isServiceAction = (t: string): t is CommandType => (SERVICE_ACTIONS as readonly string[]).includes(t);

function parse(v: string | null | undefined): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec((v ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when the agent is at least `min`. An unknown version is treated as too old (so a command is never queued for nobody). */
export function agentAtLeast(version: string | null | undefined, min: string): boolean {
  const a = parse(version), b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}
export const agentSupportsServiceActions = (version: string | null | undefined) => agentAtLeast(version, MIN_AGENT_FOR_SERVICE_ACTIONS);

/** How long an identical command is refused after the last one, to stop double clicks. Restarts keep the longer window. */
export const dedupeSeconds = (t: CommandType): number => (RESTART_COMMANDS.includes(t) ? 300 : 20);

export const COMMAND_COPY: Record<CommandType, { title: string; verb: string; done: string; danger?: boolean; describe: (label: string, server: string) => string }> = {
  restart_service: { title: "Restart service", verb: "Restart", done: "Restart requested", describe: (l, s) => `Restart ${l} on ${s}? This runs immediately.` },
  restart_container: { title: "Restart container", verb: "Restart", done: "Restart requested", describe: (l, s) => `Restart container ${l} on ${s}? This runs immediately.` },
  restart_pm2: { title: "Restart process", verb: "Restart", done: "Restart requested", describe: (l, s) => `Restart ${l} on ${s}? This runs immediately.` },
  start_service: { title: "Start service", verb: "Start", done: "Start requested", describe: (l, s) => `Start ${l} on ${s}?` },
  stop_service: { title: "Stop service", verb: "Stop", done: "Stop requested", danger: true, describe: (l, s) => `Stop ${l} on ${s}? The service stays stopped until you start it again, and its monitoring check will fail meanwhile.` },
  reset_failed_service: { title: "Reset failed state", verb: "Reset failed", done: "Reset requested", describe: (l, s) => `Clear the "failed" state of ${l} on ${s}? This does not start or stop it.` },
  daemon_reload: { title: "Reload systemd", verb: "Reload", done: "Reload requested", describe: (_l, s) => `Run systemctl daemon-reload on ${s}? systemd re-reads all unit files. It does not restart any service.` },
};
