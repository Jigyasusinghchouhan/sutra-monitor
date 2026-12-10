import { db } from "@/lib/db";
import { getActiveSso } from "@/lib/oidc";
import { passwordLoginBlocked } from "@/lib/oidc-core";

/** True when "Enforce SSO" is on and this account must sign in through the IdP instead of a password. */
export async function mustUseSso(adminId: string, role: string): Promise<boolean> {
  const cfg = await getActiveSso();
  if (!cfg?.enforceSso) return false;
  const linked = (await db.query("SELECT 1 FROM sso_identities WHERE admin_id = $1 LIMIT 1", [adminId])).rowCount === 1;
  return passwordLoginBlocked(true, role, linked);
}
