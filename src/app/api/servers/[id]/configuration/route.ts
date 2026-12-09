import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { fetchConfiguration } from "@/lib/server-configuration";
import { applyServerDetails, ConfigError, setCategoryMonitoring, setComponentMonitoring, UUID_RE, type DetailsUpdate } from "@/lib/server-config";
import type { MonitoringKey } from "@/lib/component-status";
import type { ServerConfigurationUpdate } from "@/lib/api-types";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };
const KEYS: MonitoringKey[] = ["services", "docker", "processes", "databases"];

export async function GET(_request: NextRequest, { params }: Ctx) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const config = await fetchConfiguration(id);
  return config ? ok(config) : fail("Server not found.", 404);
}

/** Edit details, frequency, category master switches and per-component toggles in ONE transaction (all or nothing). */
export async function PUT(request: NextRequest, { params }: Ctx) {
  const authz = await authorize("servers:write"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const body = await request.json().catch(() => null) as ServerConfigurationUpdate | null;
  if (!body || typeof body !== "object") return fail("A JSON body is required.");
  if (body.components !== undefined && !Array.isArray(body.components)) return fail("components must be an array.");
  if (body.monitoring !== undefined && (typeof body.monitoring !== "object" || body.monitoring === null)) return fail("monitoring must be an object.");

  const changes: Record<string, unknown> = {};
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const exists = await client.query("SELECT 1 FROM servers WHERE id = $1 AND revoked_at IS NULL FOR UPDATE", [id]);
    if (exists.rowCount !== 1) throw new ConfigError("Server not found.", 404);
    const details: DetailsUpdate = {};
    for (const k of ["displayName", "hostname", "environment", "awsInstanceId", "awsRegion", "checkIntervalSec", "osFamily"] as const) if (body[k] !== undefined) (details as Record<string, unknown>)[k] = body[k];
    const fields = await applyServerDetails(client, id, details);
    if (fields.length > 0) changes.fieldsChanged = fields;
    for (const key of KEYS) {
      const want = body.monitoring?.[key];
      if (want === undefined) continue;
      if (typeof want !== "boolean") throw new ConfigError(`monitoring.${key} must be true or false.`);
      const r = await setCategoryMonitoring(client, id, key, want);
      (changes.monitoring ??= {} as Record<string, unknown>) as Record<string, unknown>;
      (changes.monitoring as Record<string, unknown>)[key] = { on: want, checks: r.changedChecks, added: r.addedChecks };
    }
    for (const c of body.components ?? []) {
      if (typeof c?.monitor !== "boolean") throw new ConfigError("Each component needs monitor: true|false.");
      const r = await setComponentMonitoring(client, id, { kind: c.kind, name: c.name, owner: c.owner, monitor: c.monitor });
      ((changes.components ??= []) as unknown[]).push({ ...r.auditDetail, monitor: c.monitor });
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof ConfigError) return fail(error.message, error.status);
    throw error;
  } finally { client.release(); }

  await logAudit({ actorId: authz.admin.id, action: "server.configuration_update", targetType: "server", targetId: id, detail: changes });
  return ok((await fetchConfiguration(id))!);
}
