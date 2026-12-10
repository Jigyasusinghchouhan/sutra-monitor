import { NextRequest, NextResponse } from "next/server";
import { getActiveSso } from "@/lib/oidc";
import { PROVIDER_PRESETS } from "@/lib/oidc-core";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/** Public hint for the login page: is SSO on, what to call it, and is password login switched off for SSO-linked users. */
export async function GET(request: NextRequest) {
  if (!rateLimit(`sso-status:${clientIp(request)}`, 60, 60_000).ok) return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  const cfg = await getActiveSso();
  if (!cfg) return NextResponse.json({ enabled: false });
  return NextResponse.json({ enabled: true, label: PROVIDER_PRESETS[cfg.provider].label, enforced: cfg.enforceSso });
}
