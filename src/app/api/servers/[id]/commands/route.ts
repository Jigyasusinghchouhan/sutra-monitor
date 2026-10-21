import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { CONTAINER_NAME_RE, PM2_NAME_RE, PM2_OWNER_RE, UNIT_NAME_RE } from "@/lib/check-validation";
import { logAudit } from "@/lib/audit";
import { ALL_COMMANDS, DAEMON_RELOAD_TARGET, MIN_AGENT_FOR_SERVICE_ACTIONS, agentSupportsServiceActions, dedupeSeconds, isServiceAction, type CommandType } from "@/lib/agent-commands";

export const runtime = "nodejs";

const COMMAND_TYPES = new Set<string>(ALL_COMMANDS);
const UNIT_COMMANDS = new Set<string>(["restart_service", "start_service", "stop_service", "reset_failed_service"]);

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("commands:execute"); if ("error" in authz) return authz.error;
  const { id } = await params;
  const result = await db.query(
    `SELECT ac.id, ac.command_type AS "commandType", ac.target, ac.status, ac.requested_at AS "requestedAt",
            ac.completed_at AS "completedAt", ac.result_detail AS "resultDetail", a.email AS "requestedByEmail"
     FROM agent_commands ac
     LEFT JOIN admins a ON a.id = ac.requested_by
     WHERE ac.server_id = $1
     ORDER BY ac.requested_at DESC
     LIMIT 50`,
    [id],
  );
  return NextResponse.json({ commands: result.rows });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("commands:execute"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const commandType = typeof body?.commandType === "string" ? body.commandType : "";
  const target = typeof body?.target === "string" ? body.target.trim() : "";

  if (UNIT_COMMANDS.has(commandType) && /^monitor-agent(\.service)?$/.test(target)) return NextResponse.json({ error: "The agent cannot control itself; use systemctl on the host." }, { status: 400 });
  const targetOk = UNIT_COMMANDS.has(commandType) ? UNIT_NAME_RE.test(target)
    : commandType === "daemon_reload" ? target === DAEMON_RELOAD_TARGET
    : commandType === "restart_pm2" ? (() => { const i = target.indexOf(":"); return i > 0 && PM2_OWNER_RE.test(target.slice(0, i)) && PM2_NAME_RE.test(target.slice(i + 1)); })()
    : CONTAINER_NAME_RE.test(target);
  if (!COMMAND_TYPES.has(commandType) || !target || target.length > 200 || !targetOk) {
    return NextResponse.json({ error: "Unknown command, or the target is not valid for it." }, { status: 400 });
  }

  const server = await db.query("SELECT id, agent_version AS \"agentVersion\" FROM servers WHERE id = $1 AND revoked_at IS NULL", [id]);
  if (server.rowCount !== 1) return NextResponse.json({ error: "Server not found." }, { status: 404 });
  // New actions need a new agent: refuse instead of queueing a command that nobody will ever run.
  if (isServiceAction(commandType) && !agentSupportsServiceActions(server.rows[0].agentVersion as string | null)) {
    return NextResponse.json({ error: `This server's agent (${server.rows[0].agentVersion ?? "unknown version"}) is too old for this action. Update the agent to ${MIN_AGENT_FOR_SERVICE_ACTIONS} or newer.` }, { status: 409 });
  }

  const recent = await db.query(
    `SELECT id FROM agent_commands
     WHERE server_id = $1 AND command_type = $2 AND target = $3
       AND (status IN ('pending', 'in_progress') OR requested_at > now() - make_interval(secs => $4::double precision))
     LIMIT 1`,
    [id, commandType, target, dedupeSeconds(commandType as CommandType)],
  );
  if (recent.rowCount !== 0) {
    return NextResponse.json({ error: "This was already requested a moment ago. Wait for it to finish." }, { status: 429 });
  }

  const result = await db.query(
    `INSERT INTO agent_commands (server_id, command_type, target, requested_by)
     VALUES ($1, $2, $3, $4)
     RETURNING id, command_type AS "commandType", target, status, requested_at AS "requestedAt"`,
    [id, commandType, target, admin.id],
  );
  await logAudit({ actorId: admin.id, action: isServiceAction(commandType) ? "agent.service_action" : "agent.restart", targetType: "server", targetId: id, detail: { commandType, target } });
  return NextResponse.json({ command: result.rows[0] }, { status: 201 });
}
