import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const result = await db.query(`
    SELECT p.server_id AS "serverId", s.display_name AS "serverName", p.owner, p.name, p.pm_id AS "pmId", p.pid, p.status,
      p.restarts, p.unstable_restarts AS "unstableRestarts", p.started_at AS "startedAt", p.cpu_percent AS "cpuPercent",
      p.memory_bytes::float8 AS "memoryBytes", p.exec_mode AS "execMode", p.crash_looping AS "crashLooping", p.updated_at AS "updatedAt",
      COALESCE(c.enabled, false) AS "monitored", c.id AS "checkId"
    FROM server_pm2_processes p JOIN servers s ON s.id = p.server_id
    -- A pm2_process check's "target" isn't its own column: componentName() (src/lib/components.ts) derives it
    -- from config->>'owner' + '/' + config->>'name', falling back to the check's own name — mirror that here.
    LEFT JOIN checks c ON c.server_id = p.server_id AND c.check_type = 'pm2_process'
      AND COALESCE(c.config->>'owner' || '/' || (c.config->>'name'), c.name) = p.owner || '/' || p.name
      AND c.archived_at IS NULL
    WHERE s.revoked_at IS NULL
    ORDER BY s.display_name, p.owner, p.name
  `);
  // Every live server, so the page can list them all (with "no PM2 data yet" for those whose agent hasn't reported PM2).
  const servers = await db.query(`SELECT id, display_name AS name, status, agent_version AS "agentVersion" FROM servers WHERE revoked_at IS NULL AND status IN ('active', 'stale') ORDER BY display_name`);
  return NextResponse.json({ processes: result.rows, servers: servers.rows });
}
