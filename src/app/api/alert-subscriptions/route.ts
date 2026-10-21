import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { failFrom, ok } from "@/lib/api-response";
import { formatTimeOfDay } from "../../../../apps/worker/src/subscription-rules";
import type { AlertSubscriptionRowDto } from "@/lib/features/f14-types";

export const runtime = "nodejs";

/** F14 admin view: who subscribes to what (Configuration → Notifications → Subscribers). Read-only, and never any
 * secret: the personal webhook is reported only as hasWebhook. */
export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);
  const result = await db.query(
    `SELECT a.id AS "adminId", a.email, a.role, a.is_active AS "isActive",
            s.personal_email AS "personalEmail", s.teams_webhook_ciphertext IS NOT NULL AS "hasWebhook",
            s.server_scope AS "serverScope",
            COALESCE((SELECT array_agg(v.display_name ORDER BY v.display_name) FROM servers v WHERE v.id = ANY (s.server_ids)), '{}'::text[]) AS "serverNames",
            s.min_severity AS "minSeverity", s.event_types AS "eventTypes",
            s.quiet_start::text AS "quietStart", s.quiet_end::text AS "quietEnd", s.timezone, s.paused, s.updated_at AS "updatedAt"
     FROM alert_subscriptions s
     JOIN admins a ON a.id = s.admin_id
     ORDER BY lower(a.email)`,
  );
  const subscriptions: AlertSubscriptionRowDto[] = (result.rows as Array<Record<string, unknown>>).map((r) => ({
    adminId: r.adminId as string, email: r.email as string, role: r.role as string, isActive: Boolean(r.isActive),
    personalEmail: (r.personalEmail as string | null) ?? null, hasWebhook: Boolean(r.hasWebhook),
    serverScope: r.serverScope === "selected" ? "selected" : "all", serverNames: (r.serverNames as string[] | null) ?? [],
    minSeverity: r.minSeverity as AlertSubscriptionRowDto["minSeverity"], eventTypes: (r.eventTypes as AlertSubscriptionRowDto["eventTypes"]) ?? [],
    quietStart: formatTimeOfDay(r.quietStart), quietEnd: formatTimeOfDay(r.quietEnd), timezone: r.timezone as string,
    paused: Boolean(r.paused), updatedAt: new Date(r.updatedAt as string).toISOString(),
  }));
  return ok({ subscriptions });
}
