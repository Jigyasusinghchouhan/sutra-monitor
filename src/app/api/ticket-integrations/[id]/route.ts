import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { encryptSecret } from "@/lib/secrets";
import { validateIntegrationUrls, validateTicketInput } from "@/lib/ticket-integrations";
import { isUuid } from "@/lib/notification-channels";

export const runtime = "nodejs";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Integration not found." }, { status: 404 });
  const existing = (await db.query("SELECT kind, name, enabled, min_severity, config FROM ticket_integrations WHERE id = $1", [id])).rows[0];
  if (!existing) return NextResponse.json({ error: "Integration not found." }, { status: 404 });
  const body = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null) return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  // Partial update: anything not sent keeps its stored value, then the merged whole is validated like a create (credentials stay unless fully re-sent).
  const merged = { name: existing.name, enabled: existing.enabled, minSeverity: existing.min_severity, ...body, config: { ...existing.config, ...(body.config ?? {}) } };
  const parsed = validateTicketInput(merged, { kind: existing.kind });
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const v = parsed.value;
  const urlError = await validateIntegrationUrls(v.kind, v.config);
  if (urlError) return NextResponse.json({ error: urlError }, { status: 400 });
  try {
    await db.query(
      `UPDATE ticket_integrations SET name = $2, enabled = $3, min_severity = $4, config = $5,
         credentials_ciphertext = COALESCE($6, credentials_ciphertext), updated_at = now() WHERE id = $1`,
      [id, v.name, v.enabled, v.minSeverity, JSON.stringify(v.config), v.credentials ? encryptSecret(JSON.stringify(v.credentials)) : null]);
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return NextResponse.json({ error: "An integration with this name already exists." }, { status: 409 });
    throw error;
  }
  await logAudit({ actorId: authz.admin.id, action: "ticket_integration.update", targetType: "ticket_integration", targetId: id, detail: { kind: v.kind, name: v.name, enabled: v.enabled, minSeverity: v.minSeverity, credentialsChanged: v.credentials !== null } });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Integration not found." }, { status: 404 });
  const result = await db.query("DELETE FROM ticket_integrations WHERE id = $1 RETURNING kind, name", [id]);
  if (result.rowCount !== 1) return NextResponse.json({ error: "Integration not found." }, { status: 404 });
  await logAudit({ actorId: authz.admin.id, action: "ticket_integration.delete", targetType: "ticket_integration", targetId: id, detail: { kind: result.rows[0].kind, name: result.rows[0].name } });
  return NextResponse.json({ ok: true });
}
