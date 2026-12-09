import { NextResponse } from "next/server";
import { getCurrentAdmin } from "@/lib/auth";

/**
 * Single server-side authorization point for every dashboard API route. Roles map to explicit
 * permissions; a route declares the permission it needs and never inspects `role` itself.
 *
 *   viewer — read-only monitoring data
 *   tv     — the wall-display account: only the data the /tv page needs, nothing else
 *   admin  — everything
 *
 * Sensitive reads (logs, audit log, commands, notification/SMTP settings, user list) are separate
 * permissions that viewers do not hold. Adding a role later (e.g. "operator" who may acknowledge
 * incidents) means extending ROLE_PERMISSIONS, not touching routes.
 */
export type Permission =
  | "session"            // any signed-in user (own profile / own password change)
  | "tv:read"            // only what the /tv wall needs (summary, servers list, websites, per-server docker/services/metrics, live stream)
  | "monitoring:read"    // servers, checks, incidents, uptime, docker/systemd inventory
  | "audit:read"
  | "logs:read"          // raw host/container logs may contain secrets or PII
  | "servers:write"      // create/revoke servers, mint enrollment tokens
  | "checks:write"
  | "incidents:manage"   // acknowledge, resolve, escalate, delete, write reports
  | "maintenance:write"
  | "commands:execute"   // restart services/containers on monitored hosts
  | "settings:manage"    // notification channels, thresholds, SLA target
  | "users:manage";

type Role = "admin" | "viewer" | "tv";

const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission> | "all"> = {
  admin: "all",
  viewer: new Set<Permission>(["session", "monitoring:read", "tv:read"]),
  tv: new Set<Permission>(["session", "tv:read"]),
};

export type AuthorizedAdmin = { id: string; email: string; role: Role; mustChangePassword: boolean; mfaEnrollmentRequired?: boolean };

export function roleHas(role: string, permission: Permission): boolean {
  const granted = ROLE_PERMISSIONS[role as Role];
  if (!granted) return false; // unknown role: deny by default
  return granted === "all" || granted.has(permission);
}

type Options = {
  /** Only the password-change flow and /auth/me may be used while a password change is pending. */
  allowMustChange?: boolean;
  /** MFA enrollment (and /auth/me) must stay reachable while enrollment is mandatory but not yet done. */
  allowMfaEnrollment?: boolean;
};

/**
 * Returns the signed-in admin, or a ready-to-return error response:
 *   401 not signed in · 403 password change pending · 403 role lacks the permission.
 * Usage:  const authz = await authorize("checks:write"); if ("error" in authz) return authz.error;
 */
export async function authorize(
  permission: Permission,
  options: Options = {},
): Promise<{ admin: AuthorizedAdmin } | { error: NextResponse }> {
  const admin = await getCurrentAdmin() as AuthorizedAdmin | null;
  if (!admin) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  if (admin.mustChangePassword && !options.allowMustChange) {
    return { error: NextResponse.json({ error: "Password change required.", code: "PASSWORD_CHANGE_REQUIRED" }, { status: 403 }) };
  }
  if (admin.mfaEnrollmentRequired && !options.allowMfaEnrollment) {
    return { error: NextResponse.json({ error: "Two-factor authentication must be set up before continuing.", code: "MFA_ENROLLMENT_REQUIRED" }, { status: 403 }) };
  }
  if (!roleHas(admin.role, permission)) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { admin };
}
