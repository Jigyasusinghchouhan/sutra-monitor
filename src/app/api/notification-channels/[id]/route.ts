import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { encryptSecret } from "@/lib/secrets";
import { isChannelKind, isUuid, normalizeTarget, validateChannelName, validateChannelTarget, validateSigningSecret } from "@/lib/notification-channels";

export const runtime = "nodejs";

/** Update name / enabled / policyOnly, and optionally REPLACE the target or signing secret (blank = keep the stored one). */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Channel not found." }, { status: 404 });
  const body = await request.json().catch(() => null);
  const current = await db.query("SELECT kind FROM notification_channels WHERE id = $1", [id]);
  if (current.rowCount === 0) return NextResponse.json({ error: "Channel not found." }, { status: 404 });
  const kind = current.rows[0].kind;
  if (!isChannelKind(kind)) return NextResponse.json({ error: "Unknown channel kind." }, { status: 500 });
  if (body?.name !== undefined) { const e = validateChannelName(body.name); if (e) return NextResponse.json({ error: e }, { status: 400 }); }
  const newTarget = typeof body?.target === "string" && body.target.trim() !== "" ? body.target.trim() : null;
  if (newTarget) { const e = await validateChannelTarget(kind, newTarget); if (e) return NextResponse.json({ error: e }, { status: 400 }); }
  const newSigning = typeof body?.signingSecret === "string" && body.signingSecret !== "" ? body.signingSecret : null;
  if (newSigning) { const e = kind === "webhook" ? validateSigningSecret(newSigning) : "Only signed webhooks have a signing secret."; if (e) return NextResponse.json({ error: e }, { status: 400 }); }
  try {
    await db.query(
      `UPDATE notification_channels SET name = COALESCE($2, name), enabled = COALESCE($3, enabled), policy_only = COALESCE($4, policy_only),
         target_ciphertext = COALESCE($5, target_ciphertext), signing_secret_ciphertext = COALESCE($6, signing_secret_ciphertext), updated_by = $7, updated_at = now()
       WHERE id = $1`,
      [id, body?.name !== undefined ? String(body.name).trim() : null, typeof body?.enabled === "boolean" ? body.enabled : null, typeof body?.policyOnly === "boolean" ? body.policyOnly : null,
        encryptSecret(newTarget ? normalizeTarget(kind, newTarget) : null), encryptSecret(newSigning), admin.id]);
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return NextResponse.json({ error: "A channel with this name already exists." }, { status: 409 });
    throw error;
  }
  // A channel that was misconfigured when its notices came due may work now: give still-open incidents' skipped notices another go.
  if (newTarget || body?.enabled === true) {
    await db.query(
      `UPDATE notifications n SET status = 'pending', skip_reason = NULL, attempts = 0, next_attempt_at = now()
       FROM incidents i WHERE i.id = n.incident_id AND i.status IN ('open', 'acknowledged') AND n.channel_id = $1 AND n.status = 'skipped' AND n.skip_reason LIKE 'channel_%'`, [id]);
  }
  await logAudit({ actorId: admin.id, action: "notification_channel.update", targetType: "notification_channel", targetId: id,
    detail: { name: body?.name, enabled: body?.enabled, policyOnly: body?.policyOnly, targetReplaced: Boolean(newTarget), signingSecretReplaced: Boolean(newSigning) } });
  return NextResponse.json({ updated: true });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Channel not found." }, { status: 404 });
  const result = await db.query("DELETE FROM notification_channels WHERE id = $1 RETURNING kind, name", [id]);
  if (result.rowCount === 0) return NextResponse.json({ error: "Channel not found." }, { status: 404 });
  await logAudit({ actorId: admin.id, action: "notification_channel.delete", targetType: "notification_channel", targetId: id, detail: { kind: result.rows[0].kind, name: result.rows[0].name } });
  return NextResponse.json({ deleted: true });
}
