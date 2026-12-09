import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { encryptSecret } from "@/lib/secrets";
import { validateTargetUrl, validateResolvedTarget } from "../../../../../apps/worker/src/net-guard";
import { logAudit } from "@/lib/audit";

export const runtime = "nodejs";

const SELECT_FIELDS = `smtp_port AS "smtpPort", smtp_secure AS "smtpSecure", smtp_from AS "smtpFrom",
  teams_webhook_ciphertext IS NOT NULL AS "teamsConfigured", smtp_host_ciphertext IS NOT NULL AS "smtpConfigured",
  smtp_to_ciphertext IS NOT NULL AS "smtpToConfigured",
  power_automate_url_ciphertext IS NOT NULL AS "powerAutomateConfigured",
  escalation_teams_webhook_ciphertext IS NOT NULL AS "escalationConfigured", escalation_after_minutes AS "escalationAfterMinutes",
  notification_repeat_minutes AS "notificationRepeatMinutes", flapping_cooldown_minutes AS "flappingCooldownMinutes",
  power_automate_enabled AS "powerAutomateEnabled", escalation_enabled AS "escalationEnabled", group_window_seconds AS "groupWindowSeconds"`;

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const result = await db.query(`SELECT ${SELECT_FIELDS} FROM notification_settings WHERE id = true`);
  return NextResponse.json({
    settings: result.rows[0] ?? {
      smtpPort: 587, smtpSecure: false, teamsConfigured: false, smtpConfigured: false, smtpToConfigured: false, powerAutomateConfigured: false,
      escalationConfigured: false, escalationAfterMinutes: 15, notificationRepeatMinutes: 0, flappingCooldownMinutes: 0, powerAutomateEnabled: true, escalationEnabled: true, groupWindowSeconds: 0,
    },
  });
}

export async function PUT(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const body = await request.json().catch(() => null);
  // Webhook URLs are fetched server-side by the worker: same SSRF rules as monitored targets, https only.
  for (const [label, value] of [["Teams webhook", body?.teamsWebhook], ["Power Automate URL", body?.powerAutomateUrl], ["Escalation webhook", body?.escalationTeamsWebhook]] as const) {
    if (typeof value !== "string" || value.trim() === "") continue;
    const target = validateTargetUrl(value.trim(), { httpsOnly: true });
    if (!target.ok) return NextResponse.json({ error: `${label}: ${target.error}` }, { status: 400 });
    const resolved = await validateResolvedTarget(target.url.hostname);
    if (!resolved.ok) return NextResponse.json({ error: `${label}: ${resolved.error}` }, { status: 400 });
  }
  const notificationRepeatMinutes = Number.isFinite(Number(body?.notificationRepeatMinutes)) ? Math.max(0, Number(body.notificationRepeatMinutes)) : 0;
  const flappingCooldownMinutes = Number.isFinite(Number(body?.flappingCooldownMinutes)) ? Math.max(0, Number(body.flappingCooldownMinutes)) : 0;
  const escalationAfterMinutes = Number.isFinite(Number(body?.escalationAfterMinutes)) && Number(body.escalationAfterMinutes) > 0 ? Number(body.escalationAfterMinutes) : 15;
  const result = await db.query(
    `INSERT INTO notification_settings (id, teams_webhook_ciphertext, smtp_host_ciphertext, smtp_port, smtp_secure, smtp_user_ciphertext, smtp_password_ciphertext, smtp_from, smtp_to_ciphertext, power_automate_url_ciphertext, escalation_teams_webhook_ciphertext, escalation_after_minutes, notification_repeat_minutes, flapping_cooldown_minutes, updated_by)
     VALUES (true, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     ON CONFLICT (id) DO UPDATE SET teams_webhook_ciphertext = COALESCE($1, notification_settings.teams_webhook_ciphertext), smtp_host_ciphertext = COALESCE($2, notification_settings.smtp_host_ciphertext), smtp_port = $3, smtp_secure = $4, smtp_user_ciphertext = COALESCE($5, notification_settings.smtp_user_ciphertext), smtp_password_ciphertext = COALESCE($6, notification_settings.smtp_password_ciphertext), smtp_from = $7, smtp_to_ciphertext = COALESCE($8, notification_settings.smtp_to_ciphertext), power_automate_url_ciphertext = COALESCE($9, notification_settings.power_automate_url_ciphertext), escalation_teams_webhook_ciphertext = COALESCE($10, notification_settings.escalation_teams_webhook_ciphertext), escalation_after_minutes = $11, notification_repeat_minutes = $12, flapping_cooldown_minutes = $13, updated_by = $14, updated_at = now()
     RETURNING ${SELECT_FIELDS}`,
    [
      encryptSecret(typeof body?.teamsWebhook === "string" ? body.teamsWebhook : null),
      encryptSecret(typeof body?.smtpHost === "string" ? body.smtpHost : null),
      Number(body?.smtpPort ?? 587),
      Boolean(body?.smtpSecure),
      encryptSecret(typeof body?.smtpUser === "string" ? body.smtpUser : null),
      encryptSecret(typeof body?.smtpPassword === "string" ? body.smtpPassword : null),
      typeof body?.smtpFrom === "string" ? body.smtpFrom : null,
      encryptSecret(typeof body?.smtpTo === "string" ? body.smtpTo : null),
      encryptSecret(typeof body?.powerAutomateUrl === "string" ? body.powerAutomateUrl : null),
      encryptSecret(typeof body?.escalationTeamsWebhook === "string" ? body.escalationTeamsWebhook : null),
      escalationAfterMinutes,
      notificationRepeatMinutes,
      flappingCooldownMinutes,
      admin.id,
    ],
  );
  // On/off switches (only changed when the caller sends them, so older clients leave them alone). The stored URLs are kept.
  const paEnabled = typeof body?.powerAutomateEnabled === "boolean" ? body.powerAutomateEnabled : null;
  const escEnabled = typeof body?.escalationEnabled === "boolean" ? body.escalationEnabled : null;
  if (paEnabled !== null || escEnabled !== null) {
    await db.query("UPDATE notification_settings SET power_automate_enabled = COALESCE($1, power_automate_enabled), escalation_enabled = COALESCE($2, escalation_enabled) WHERE id = true", [paEnabled, escEnabled]);
  }
  // Channels that were "not configured" when their notices came due may be configured now: give notices for
  // still-open incidents another go (a skip is terminal otherwise, and a persistent incident would never be announced).
  await db.query(
    `UPDATE notifications n SET status = 'pending', skip_reason = NULL, attempts = 0, next_attempt_at = now()
     FROM incidents i WHERE i.id = n.incident_id AND i.status IN ('open', 'acknowledged')
       AND n.status = 'skipped' AND n.skip_reason LIKE 'channel_not_configured%'`,
  );
  await logAudit({ actorId: admin.id, action: "notification_settings.update", targetType: "notification_settings", detail: { powerAutomateEnabled: paEnabled, escalationEnabled: escEnabled } });
  const fresh = await db.query(`SELECT ${SELECT_FIELDS} FROM notification_settings WHERE id = true`);
  return NextResponse.json({ settings: fresh.rows[0] ?? result.rows[0] });
}
