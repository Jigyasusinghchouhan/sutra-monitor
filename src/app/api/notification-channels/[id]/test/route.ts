import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { decryptSecret } from "@/lib/secrets";
import { isUuid } from "@/lib/notification-channels";
import { loadSmtpConfig, sendChannelTest, type ChannelRow } from "../../../../../../apps/worker/src/channels";

export const runtime = "nodejs";

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Channel not found." }, { status: 404 });
  const result = await db.query("SELECT id, kind, name, target_ciphertext, signing_secret_ciphertext, enabled FROM notification_channels WHERE id = $1", [id]);
  const row = result.rows[0];
  if (!row) return NextResponse.json({ error: "Channel not found." }, { status: 404 });
  let ok = true; let error: string | null = null;
  try {
    const channel: ChannelRow = { id: row.id, kind: row.kind, name: row.name, target: decryptSecret(row.target_ciphertext) ?? "", signingSecret: decryptSecret(row.signing_secret_ciphertext), enabled: row.enabled };
    await sendChannelTest(channel, admin.email, row.kind === "email" ? await loadSmtpConfig(db) : undefined, db);
  } catch (e) { ok = false; error = e instanceof Error ? e.message : "Send failed."; }
  await logAudit({ actorId: admin.id, action: "notification_channel.test", targetType: "notification_channel", targetId: id, detail: { ok, error } });
  return NextResponse.json({ ok, error }, { status: ok ? 200 : 502 });
}
