import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { fetchServerSummaries } from "@/lib/server-summary";
import { applyServerDetails, ConfigError, UUID_RE, type DetailsUpdate } from "@/lib/server-config";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Ctx) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const [server] = await fetchServerSummaries(id);
  if (!server) return fail("Server not found.", 404);
  return ok({ server });
}

async function updateDetails(id: string, body: DetailsUpdate | null): Promise<string[]> {
  if (!UUID_RE.test(id)) throw new ConfigError("Invalid id.");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const changed = await applyServerDetails(client, id, body ?? {});
    if (changed.length === 0) throw new ConfigError("Nothing to update.");
    await client.query("COMMIT");
    return changed;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
}

/** Edit server details and configuration: name, host label, AWS / On-Prem, AWS details, health-check frequency. PUT is an alias of PATCH. */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const authz = await authorize("servers:write"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  try {
    const changed = await updateDetails(id, await request.json().catch(() => null));
    await logAudit({ actorId: authz.admin.id, action: "server.update", targetType: "server", targetId: id, detail: { fieldsChanged: changed } });
  } catch (error) { if (error instanceof ConfigError) return fail(error.message, error.status); throw error; }
  const [server] = await fetchServerSummaries(id);
  return ok({ server });
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const authz = await authorize("servers:write"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  try {
    const changed = await updateDetails(id, await request.json().catch(() => null));
    await logAudit({ actorId: authz.admin.id, action: "server.update", targetType: "server", targetId: id, detail: { fieldsChanged: changed } });
  } catch (error) { if (error instanceof ConfigError) return fail(error.message, error.status); throw error; }
  const [server] = await fetchServerSummaries(id);
  return ok({ server });
}

export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const authz = await authorize("servers:write"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);

  const result = await db.query(
    `UPDATE servers SET status = 'revoked', revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id, display_name`,
    [id],
  );
  if (result.rowCount !== 1) return fail("Server not found.", 404);

  await db.query(`UPDATE checks SET archived_at = now() WHERE server_id = $1 AND archived_at IS NULL`, [id]);
  // Cut the agent off immediately: its credential must stop working everywhere, not just on heartbeats.
  await db.query(`UPDATE agent_credentials SET revoked_at = now() WHERE server_id = $1 AND revoked_at IS NULL`, [id]);
  await db.query(`UPDATE enrollment_tokens SET used_at = COALESCE(used_at, now()) WHERE used_by_server = $1 AND used_at IS NULL`, [id]);
  await logAudit({ actorId: admin.id, action: "server.delete", targetType: "server", targetId: id, detail: { displayName: result.rows[0].display_name } });

  return ok({ deleted: true });
}
