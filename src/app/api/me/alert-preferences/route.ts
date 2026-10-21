import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { encryptSecret } from "@/lib/secrets";
import { logAudit } from "@/lib/audit";
import { parsePreferences, PREFERENCE_COLUMNS, toPreferencesDto } from "@/lib/features/f14-alert-prefs";
import { validateResolvedTarget } from "../../../../../apps/worker/src/net-guard";
import { maskWebhookUrl } from "../../../../../apps/worker/src/subscription-rules";

export const runtime = "nodejs";

/** F14: the caller's OWN alert preferences. Any signed-in user (viewer included) — personal settings, like the
 * password change. The row is always keyed by the session's admin id; nothing in the request can name another user. */
export async function GET() {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const result = await db.query(`SELECT ${PREFERENCE_COLUMNS} FROM alert_subscriptions WHERE admin_id = $1`, [authz.admin.id]);
  return ok({ preferences: toPreferencesDto(result.rows[0]) });
}

export async function PUT(request: NextRequest) {
  const authz = await authorize("session"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const parsed = parsePreferences(await request.json().catch(() => null));
  if (!parsed.ok) return fail(parsed.error);
  const p = parsed.value;

  if (p.webhookUrl) {
    // Save-time DNS check (the worker enforces it again at connect time, defeating DNS rebinding).
    const resolved = await validateResolvedTarget(new URL(p.webhookUrl).hostname);
    if (!resolved.ok) return fail(`Webhook: ${resolved.error}`);
  }
  if (p.serverScope === "selected") {
    const known = await db.query("SELECT count(*)::int AS n FROM servers WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL", [p.serverIds]);
    if (known.rows[0].n !== p.serverIds.length) return fail("One or more selected servers do not exist.");
  }

  const result = await db.query(
    `INSERT INTO alert_subscriptions (admin_id, personal_email, teams_webhook_ciphertext, teams_webhook_hint, server_scope, server_ids, min_severity, event_types, quiet_start, quiet_end, timezone, paused)
     VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8::text[], $9::time, $10::time, $11, $12)
     ON CONFLICT (admin_id) DO UPDATE SET
       personal_email = EXCLUDED.personal_email,
       teams_webhook_ciphertext = CASE WHEN $13::boolean THEN NULL ELSE COALESCE(EXCLUDED.teams_webhook_ciphertext, alert_subscriptions.teams_webhook_ciphertext) END,
       teams_webhook_hint = CASE WHEN $13::boolean THEN NULL ELSE COALESCE(EXCLUDED.teams_webhook_hint, alert_subscriptions.teams_webhook_hint) END,
       server_scope = EXCLUDED.server_scope, server_ids = EXCLUDED.server_ids, min_severity = EXCLUDED.min_severity, event_types = EXCLUDED.event_types,
       quiet_start = EXCLUDED.quiet_start, quiet_end = EXCLUDED.quiet_end, timezone = EXCLUDED.timezone, paused = EXCLUDED.paused, updated_at = now()
     RETURNING ${PREFERENCE_COLUMNS}`,
    [
      admin.id, p.personalEmail, encryptSecret(p.webhookUrl), p.webhookUrl ? maskWebhookUrl(p.webhookUrl) : null,
      p.serverScope, p.serverIds, p.minSeverity, p.eventTypes, p.quietStart, p.quietEnd, p.timezone, p.paused, p.clearWebhook,
    ],
  );
  const preferences = toPreferencesDto(result.rows[0]);
  // No addresses or URLs in the audit trail: only what changed in shape.
  await logAudit({
    actorId: admin.id, action: "alert_preferences.update", targetType: "admin", targetId: admin.id,
    detail: {
      email: Boolean(preferences.personalEmail), webhook: preferences.hasWebhook, webhookReplaced: Boolean(p.webhookUrl), webhookRemoved: p.clearWebhook,
      serverScope: p.serverScope, servers: p.serverIds.length, minSeverity: p.minSeverity, eventTypes: p.eventTypes,
      quietHours: p.quietStart ? `${p.quietStart}-${p.quietEnd} ${p.timezone}` : null, paused: p.paused,
    },
  });
  return ok({ preferences });
}
