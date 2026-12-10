import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { isUuid } from "@/lib/notification-channels";
import { inboundUrl, validateSourceInput } from "@/lib/alert-sources";

export const runtime = "nodejs";

/** Update name/enabled/severity/topic, or { rotateToken: true } to issue a new URL (the old one stops working at once; the new URL is returned once). */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Alert source not found." }, { status: 404 });
  const existing = (await db.query(`SELECT name, kind, enabled, default_severity AS "defaultSeverity", sns_topic_arn AS "snsTopicArn" FROM alert_sources WHERE id = $1`, [id])).rows[0];
  if (!existing) return NextResponse.json({ error: "Alert source not found." }, { status: 404 });
  const body = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null) return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  const parsed = validateSourceInput({ ...existing, ...body, kind: existing.kind });
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const v = parsed.value;
  const token = body.rotateToken === true ? createSecret() : null;
  try {
    await db.query(
      `UPDATE alert_sources SET name = $2, enabled = $3, default_severity = $4, sns_topic_arn = $5,
         token_hash = COALESCE($6, token_hash), token_prefix = COALESCE($7, token_prefix), updated_at = now() WHERE id = $1`,
      [id, v.name, v.enabled, v.defaultSeverity, v.snsTopicArn, token ? hashSecret(token) : null, token ? token.slice(0, 6) : null]);
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return NextResponse.json({ error: "An alert source with this name already exists." }, { status: 409 });
    throw error;
  }
  await logAudit({ actorId: authz.admin.id, action: token ? "alert_source.rotate_token" : "alert_source.update", targetType: "alert_source", targetId: id, detail: { name: v.name, enabled: v.enabled, defaultSeverity: v.defaultSeverity } });
  return NextResponse.json({ ok: true, ...(token ? { url: inboundUrl(token) } : {}) });
}

/** Removing a source stops its URL; open incidents it raised are resolved by the worker's orphan sweep once their checks are archived. */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Alert source not found." }, { status: 404 });
  const result = await db.query("DELETE FROM alert_sources WHERE id = $1 RETURNING name, kind", [id]);
  if (result.rowCount !== 1) return NextResponse.json({ error: "Alert source not found." }, { status: 404 });
  await db.query(`UPDATE checks SET archived_at = now() WHERE check_type = 'external_alert' AND archived_at IS NULL AND config->>'sourceId' = $1`, [id]);
  await logAudit({ actorId: authz.admin.id, action: "alert_source.delete", targetType: "alert_source", targetId: id, detail: { name: result.rows[0].name, kind: result.rows[0].kind } });
  return NextResponse.json({ ok: true });
}
