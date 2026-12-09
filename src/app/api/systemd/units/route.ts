import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { serviceStatus } from "@/lib/component-status";
import type { SystemdUnitDto } from "@/lib/api-types";

export const runtime = "nodejs";

/** Fleet-wide systemd service/timer inventory (every server, joined). Non-enveloped (like /uptime, /pipeline);
 * see api-client.legacyGet. `status` is derived the same way as the per-server services endpoint.
 * The agent auto-discovers EVERY unit on the box with no check required (same zero-config visibility as
 * Docker), so this includes stock OS services (systemd-journald, cron, NetworkManager, getty@tty1, …) —
 * `monitored` (an enabled check exists, same join the per-server services route uses) lets the UI default
 * to hiding that noise instead of listing every default Linux service on every server. */
export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const result = await db.query(`
    SELECT u.server_id AS "serverId", s.display_name AS "serverName", s.environment AS "environment", u.unit_type AS "unitType", u.name,
      u.active_state AS "activeState", u.enabled_state AS "enabledState", u.last_result AS "lastResult",
      u.restart_count AS "restartCount", u.crash_looping AS "crashLooping", u.updated_at AS "updatedAt",
      c.enabled AS "monitored", c.id AS "checkId"
    FROM server_systemd_units u
    JOIN servers s ON s.id = u.server_id
    -- A systemd check's "target" isn't its own column: componentName() (src/lib/components.ts) derives it
    -- from config->>'unit', falling back to the check's own name — mirror that exactly here.
    LEFT JOIN checks c ON c.server_id = u.server_id AND COALESCE(c.config->>'unit', c.name) = u.name
      AND c.check_type = (CASE u.unit_type WHEN 'timer' THEN 'systemd_timer' ELSE 'systemd_service' END)
      AND c.archived_at IS NULL
    WHERE s.revoked_at IS NULL
    ORDER BY s.display_name, u.unit_type, u.name
  `);
  const units: SystemdUnitDto[] = result.rows.map((u: Omit<SystemdUnitDto, "status" | "monitored"> & { monitored: boolean | null }) => ({
    ...u, monitored: Boolean(u.monitored), status: serviceStatus(u.unitType, u.activeState, Boolean(u.crashLooping), u.lastResult, u.enabledState),
  }));
  return NextResponse.json({ units });
}
