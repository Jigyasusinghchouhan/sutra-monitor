import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { encryptSecret } from "@/lib/secrets";
import { sealSnmpSecrets, scrubSnmpSecrets } from "@/lib/snmp-secrets";
import { validateCheckConfig } from "@/lib/check-validation";
import { scrubApiFlowConfig } from "@/lib/api-flow-config";
import { parseReliability, RELIABILITY_COLUMNS } from "@/lib/check-reliability";

export const runtime = "nodejs";

/** config.authPasswordCiphertext never leaves this route — the client only ever sees whether
 * basic auth is configured, same pattern as every other encrypted secret in this app. */
function scrubConfig(config: Record<string, unknown> | null): Record<string, unknown> | null {
  config = scrubSnmpSecrets(config);
  if (config && typeof config === "object" && Array.isArray((config as Record<string, unknown>).steps)) return scrubApiFlowConfig(config);
  if (!config || typeof config !== "object" || !("authPasswordCiphertext" in config)) return config;
  const { authPasswordCiphertext: _authPasswordCiphertext, ...rest } = config;
  return { ...rest, authConfigured: true };
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("checks:write"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;

  const body = await request.json().catch(() => null);
  const updates: string[] = [];
  const values: unknown[] = [id];

  if (body?.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 120) return NextResponse.json({ error: "Invalid name." }, { status: 400 });
    values.push(name);
    updates.push(`name = $${values.length}`);
  }

  if (body?.intervalSec !== undefined) {
    const intervalSec = Number(body.intervalSec);
    if (!Number.isInteger(intervalSec) || intervalSec < 5) return NextResponse.json({ error: "Invalid interval." }, { status: 400 });
    values.push(intervalSec);
    updates.push(`interval_sec = $${values.length}`);
  }

  if (body?.failureThreshold !== undefined) {
    const failureThreshold = Number(body.failureThreshold);
    if (!Number.isInteger(failureThreshold) || failureThreshold < 1) return NextResponse.json({ error: "Invalid failure threshold." }, { status: 400 });
    values.push(failureThreshold);
    updates.push(`failure_threshold = $${values.length}`);
  }

  if (body?.recoveryThreshold !== undefined) {
    const recoveryThreshold = Number(body.recoveryThreshold);
    if (!Number.isInteger(recoveryThreshold) || recoveryThreshold < 1) return NextResponse.json({ error: "Invalid recovery threshold." }, { status: 400 });
    values.push(recoveryThreshold);
    updates.push(`recovery_threshold = $${values.length}`);
  }

  const reliability = parseReliability(body);
  if (!reliability.ok) return NextResponse.json({ error: reliability.error }, { status: 400 });
  for (const [key, value] of Object.entries(reliability.values)) {
    values.push(value);
    updates.push(`${RELIABILITY_COLUMNS[key as keyof typeof RELIABILITY_COLUMNS]} = $${values.length}`);
  }

  if (body?.enabled !== undefined) {
    values.push(Boolean(body.enabled));
    updates.push(`enabled = $${values.length}`);
  }

  if (body?.config !== undefined) {
    if (!body.config || typeof body.config !== "object" || Array.isArray(body.config)) {
      return NextResponse.json({ error: "Invalid config." }, { status: 400 });
    }
    const typeRow = await db.query("SELECT check_type FROM checks WHERE id = $1 AND archived_at IS NULL", [id]);
    if (typeRow.rowCount !== 1) return NextResponse.json({ error: "Check not found." }, { status: 404 });
    const stored = typeRow.rows[0].check_type === "api_flow" ? await db.query("SELECT config FROM checks WHERE id = $1", [id]) : null;
    const validated = await validateCheckConfig(typeRow.rows[0].check_type as string, body.config, (stored?.rows[0]?.config as Record<string, unknown> | undefined) ?? null);
    if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 });
    const config = { ...validated.config } as Record<string, unknown>;
    if (typeof config.authPassword === "string") {
      if (config.authPassword) {
        config.authPasswordCiphertext = encryptSecret(config.authPassword);
      } else {
        // Blank password field means "keep the current one" — the client never sees the real
        // ciphertext (scrubConfig), so it can't round-trip it back to us unless we fetch it.
        const existing = await db.query("SELECT config FROM checks WHERE id = $1", [id]);
        config.authPasswordCiphertext = (existing.rows[0]?.config as Record<string, unknown> | undefined)?.authPasswordCiphertext ?? null;
      }
      delete config.authPassword;
    }
    sealSnmpSecrets(typeRow.rows[0].check_type as string, config);
    values.push(JSON.stringify(config));
    updates.push(`config = $${values.length}`);
  }

  if (body?.isPublic !== undefined) {
    values.push(Boolean(body.isPublic));
    updates.push(`is_public = $${values.length}`);
  }

  if (updates.length === 0) return NextResponse.json({ error: "Nothing to update." }, { status: 400 });

  const result = await db.query(
    `UPDATE checks SET ${updates.join(", ")} WHERE id = $1 AND archived_at IS NULL
     RETURNING id, check_type AS "checkType", name, server_id AS "serverId", config,
       interval_sec AS "intervalSec", failure_threshold AS "failureThreshold",
       recovery_threshold AS "recoveryThreshold", severity, enabled, is_public AS "isPublic",
       retry_interval_sec AS "retryIntervalSec", confirmations, flap_cooldown_minutes AS "flapCooldownMinutes"`,
    values,
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Check not found." }, { status: 404 });
  // Log which fields changed, not the raw body — body.config can carry a plaintext basic-auth
  // password, and the whole point of encrypting it is defeated if it then sits in audit_log forever.
  await logAudit({ actorId: admin.id, action: "check.update", targetType: "check", targetId: id, detail: { fieldsChanged: Object.keys(body ?? {}) } });
  return NextResponse.json({ check: { ...result.rows[0], config: scrubConfig(result.rows[0].config) } });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("checks:write"); if ("error" in authz) return authz.error;
  const admin = authz.admin;
  const { id } = await params;

  const result = await db.query(
    `UPDATE checks SET archived_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING id, name`,
    [id],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Check not found." }, { status: 404 });
  await logAudit({ actorId: admin.id, action: "check.delete", targetType: "check", targetId: id, detail: { name: result.rows[0].name } });
  return NextResponse.json({ deleted: true });
}
