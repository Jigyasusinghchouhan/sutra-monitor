import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { isChannelKind, normalizeTarget, secretHint, validateChannelName, validateChannelTarget, validateSigningSecret } from "@/lib/notification-channels";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const result = await db.query(
    `SELECT id, kind, name, enabled, policy_only AS "policyOnly", target_ciphertext, signing_secret_ciphertext IS NOT NULL AS "signed", created_at AS "createdAt"
     FROM notification_channels ORDER BY created_at`);
  const channels = result.rows.map(({ target_ciphertext, ...row }) => {
    let hint: string | null = null;
    try { hint = secretHint(row.kind, decryptSecret(target_ciphertext)); } catch { hint = null; }
    return { ...row, targetHint: hint };
  });
  return NextResponse.json({ channels });
}

export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const body = await request.json().catch(() => null);
  const kind = body?.kind;
  if (!isChannelKind(kind)) return NextResponse.json({ error: "kind must be slack, teams_webhook, pagerduty, webhook, google_chat, email or web_push." }, { status: 400 });
  const nameError = validateChannelName(body?.name);
  if (nameError) return NextResponse.json({ error: nameError }, { status: 400 });
  const targetError = await validateChannelTarget(kind, body?.target);
  if (targetError) return NextResponse.json({ error: targetError }, { status: 400 });
  let signing: string | null = null;
  if (kind === "webhook" && typeof body?.signingSecret === "string" && body.signingSecret !== "") {
    const signError = validateSigningSecret(body.signingSecret);
    if (signError) return NextResponse.json({ error: signError }, { status: 400 });
    signing = body.signingSecret;
  }
  const name = String(body.name).trim();
  try {
    const result = await db.query(
      `INSERT INTO notification_channels (kind, name, target_ciphertext, signing_secret_ciphertext, enabled, policy_only, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
      [kind, name, encryptSecret(normalizeTarget(kind, String(body.target))), encryptSecret(signing), body?.enabled !== false, body?.policyOnly === true, admin.id]);
    await logAudit({ actorId: admin.id, action: "notification_channel.create", targetType: "notification_channel", targetId: result.rows[0].id, detail: { kind, name, signed: Boolean(signing) } });
    return NextResponse.json({ id: result.rows[0].id }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return NextResponse.json({ error: "A channel with this name already exists." }, { status: 409 });
    throw error;
  }
}
