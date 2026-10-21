import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { fetchServerSummaries } from "@/lib/server-summary";
import { AGENT_STATUS } from "@/lib/status";
import type { AgentDto, AgentsResponse } from "@/lib/api-types";

export const runtime = "nodejs";

const SORTS: Record<string, (a: AgentDto) => string | number | null> = {
  name: (a) => a.serverName.toLowerCase(), server: (a) => a.serverName.toLowerCase(), status: (a) => a.status, hosting: (a) => a.environment, environment: (a) => a.environment,
  version: (a) => a.version, hostname: (a) => a.hostname, ip: (a) => a.ip, lastHeartbeat: (a) => a.heartbeatAgeSec, cpu: (a) => a.cpuPercent, mem: (a) => a.memPercent, disk: (a) => a.diskPercent, uptime: (a) => a.uptimeSec,
};

/** One row per agent (an agent is the thing installed on a server). summary = unfiltered totals for the cards.
 * Optional ?q=&status=&hosting=&sort=&order=&page=&pageSize= (page info is returned only when page/pageSize is given). */
export async function GET(request: NextRequest) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const p = request.nextUrl.searchParams;
  const status = p.get("status"); const hosting = p.get("hosting"); const sort = p.get("sort"); const order = p.get("order") === "desc" ? -1 : 1;
  if (status && !(status in AGENT_STATUS)) return fail("status must be connected, stale, offline or pending.");
  if (hosting && hosting !== "aws" && hosting !== "on_prem") return fail("hosting must be aws or on_prem.");
  if (sort && !SORTS[sort]) return fail(`sort must be one of ${Object.keys(SORTS).join(", ")}.`);

  const servers = await fetchServerSummaries();
  const all: AgentDto[] = servers.map((s) => ({
    id: s.id, serverId: s.id, serverName: s.name, environment: s.environment, status: s.agentStatus, version: s.agent.version, hostname: s.agent.hostname ?? s.hostLabel,
    lastHeartbeat: s.lastHeartbeat, heartbeatAgeSec: s.heartbeatAgeSec, ip: s.agent.ip, os: s.agent.os,
    cpuPercent: s.cpuPercent, memPercent: s.memPercent, diskPercent: s.diskPercent, uptimeSec: s.agent.uptimeSec, lastError: s.agent.lastError, checkIntervalSec: s.checkIntervalSec,
  }));
  const count = (st: string) => all.filter((a) => a.status === st).length;
  const summary = { total: all.length, healthy: count("connected"), stale: count("stale"), offline: count("offline"), pending: count("pending") };

  const q = p.get("q")?.trim().toLowerCase();
  let agents = all.filter((a) => (!status || a.status === status) && (!hosting || a.environment === hosting)
    && (!q || [a.serverName, a.hostname, a.ip, a.version, a.os].some((v) => v?.toLowerCase().includes(q))));
  if (sort) {
    const key = SORTS[sort];
    // heartbeat age sorts "most recent first" when ascending-by-lastHeartbeat; nulls always last.
    agents = [...agents].sort((a, b) => {
      const x = key(a); const y = key(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * order;
    });
  }
  const response: AgentsResponse = { agents, summary };
  if (p.has("page") || p.has("pageSize")) {
    const pageSize = Math.min(Math.max(Number(p.get("pageSize")) || 25, 1), 200);
    const page = Math.max(Number(p.get("page")) || 1, 1);
    response.page = { page, pageSize, totalItems: agents.length };
    response.agents = agents.slice((page - 1) * pageSize, page * pageSize);
  }
  return ok(response);
}
