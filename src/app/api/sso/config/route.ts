import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { encryptSecret } from "@/lib/secrets";
import { discover, getSsoConfig, redirectUri } from "@/lib/oidc";
import { PROVIDER_PRESETS, validateSsoConfig } from "@/lib/oidc-core";
import { allowedEmailDomain } from "@/lib/email-domain";

export const runtime = "nodejs";

/** Current SSO settings. The client secret is never returned, only whether one is stored. */
export async function GET() {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const cfg = await getSsoConfig();
  return NextResponse.json({
    configured: Boolean(cfg),
    redirectUri: redirectUri(),
    envDomainRestriction: allowedEmailDomain(),
    presets: PROVIDER_PRESETS,
    config: cfg && {
      enabled: cfg.enabled, provider: cfg.provider, issuerUrl: cfg.issuerUrl, clientId: cfg.clientId, hasClientSecret: true,
      allowedDomains: cfg.allowedDomains, defaultRole: cfg.defaultRole, enforceSso: cfg.enforceSso, updatedAt: cfg.updatedAt, updatedBy: cfg.updatedBy,
    },
  });
}

/** Saves SSO settings. Enabling requires a working discovery document (fetched through the SSRF guard) and NEXT_PUBLIC_APP_URL. */
export async function PUT(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const parsed = validateSsoConfig(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const v = parsed.value;
  const existing = await getSsoConfig();
  if (!existing && !v.clientSecret) return NextResponse.json({ error: "Client secret is required." }, { status: 400 });
  if (v.enforceSso && !v.enabled) return NextResponse.json({ error: "Enforce SSO only makes sense while SSO is enabled." }, { status: 400 });
  if (v.enabled) {
    if (!redirectUri()) return NextResponse.json({ error: "Set NEXT_PUBLIC_APP_URL (the public https URL of this app) before enabling SSO." }, { status: 409 });
    try { await discover(v.issuerUrl); } catch (e) {
      return NextResponse.json({ error: `Could not use this issuer: ${e instanceof Error ? e.message : "discovery failed"}` }, { status: 400 });
    }
  }
  const ciphertext = v.clientSecret ? encryptSecret(v.clientSecret) : existing!.clientSecretCiphertext;
  await db.query(
    `INSERT INTO sso_config (id, enabled, provider, issuer_url, client_id, client_secret_ciphertext, allowed_domains, default_role, enforce_sso, updated_at, updated_by)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, now(), $9)
     ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, provider = EXCLUDED.provider, issuer_url = EXCLUDED.issuer_url, client_id = EXCLUDED.client_id,
       client_secret_ciphertext = EXCLUDED.client_secret_ciphertext, allowed_domains = EXCLUDED.allowed_domains, default_role = EXCLUDED.default_role,
       enforce_sso = EXCLUDED.enforce_sso, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [v.enabled, v.provider, v.issuerUrl, v.clientId, ciphertext, v.allowedDomains, v.defaultRole, v.enforceSso, authz.admin.id],
  );
  await logAudit({
    actorId: authz.admin.id, action: "sso.config_changed", targetType: "sso",
    detail: { enabled: v.enabled, provider: v.provider, issuer: v.issuerUrl, clientId: v.clientId, secretChanged: Boolean(v.clientSecret), allowedDomains: v.allowedDomains, defaultRole: v.defaultRole, enforceSso: v.enforceSso },
  });
  return NextResponse.json({ ok: true });
}
