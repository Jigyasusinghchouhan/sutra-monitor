import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { createSecret, hashSecret } from "@/lib/agent-crypto";
import { SOURCE_KINDS, type SourceKind } from "@/lib/inbound-alerts";
import { inboundUrl, validateSourceInput } from "@/lib/alert-sources";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const result = await db.query(
    `SELECT id, name, kind, enabled, default_severity AS "defaultSeverity", sns_topic_arn AS "snsTopicArn", token_prefix AS "tokenPrefix",
            last_received_at AS "lastReceivedAt", last_error AS "lastError", created_at AS "createdAt",
            (SELECT count(*)::int FROM checks c JOIN incidents i ON i.check_id = c.id AND i.status IN ('open', 'acknowledged')
              WHERE c.check_type = 'external_alert' AND c.archived_at IS NULL AND c.config->>'sourceId' = s.id::text) AS "openIncidents"
     FROM alert_sources s ORDER BY created_at`);
  return NextResponse.json({ sources: result.rows, kinds: SOURCE_KINDS });
}

/** Creates a source and returns its URL ONCE: the token is stored only as a SHA-256 and cannot be shown again (rotate it instead). */
export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const body = await request.json().catch(() => null);
  const parsed = validateSourceInput(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const v = parsed.value;
  const token = createSecret();
  try {
    const created = await db.query(
      `INSERT INTO alert_sources (name, kind, token_hash, token_prefix, enabled, default_severity, sns_topic_arn, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [v.name, v.kind as SourceKind, hashSecret(token), token.slice(0, 6), v.enabled, v.defaultSeverity, v.snsTopicArn, authz.admin.id]);
    const id = created.rows[0].id as string;
    await logAudit({ actorId: authz.admin.id, action: "alert_source.create", targetType: "alert_source", targetId: id, detail: { name: v.name, kind: v.kind, defaultSeverity: v.defaultSeverity } });
    return NextResponse.json({ id, url: inboundUrl(token) }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return NextResponse.json({ error: "An alert source with this name already exists." }, { status: 409 });
    throw error;
  }
}
