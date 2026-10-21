// Who may be given an account: only addresses at the company domain. Used when creating the first administrator and when an
// administrator adds a user, so a typo or an outside address can never become a login. Exact match: "a@sutra.breezestay.in" only.
// (MONITOR_ALLOWED_EMAIL_DOMAIN overrides the domain for isolated test environments.)

export const DEFAULT_EMAIL_DOMAIN = "sutra.breezestay.in";

export const allowedEmailDomain = (env: Record<string, string | undefined> = process.env): string =>
  (env.MONITOR_ALLOWED_EMAIL_DOMAIN?.trim().toLowerCase().replace(/^@/, "") || DEFAULT_EMAIL_DOMAIN);

/** True only for `name@<domain>` with nothing after the domain: not subdomains, not look-alikes such as sutra.breezestay.in.evil.com or evilsutra.breezestay.in. */
export function isAllowedEmail(email: unknown, env: Record<string, string | undefined> = process.env): boolean {
  if (typeof email !== "string" || email.length > 254) return false;
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1 || e.indexOf("@") !== at) return false;            // exactly one @, and a name before it
  const local = e.slice(0, at);
  return /^[^\s@]+$/.test(local) && e.slice(at + 1) === allowedEmailDomain(env);
}

export const emailDomainMessage = (env: Record<string, string | undefined> = process.env) => `Only @${allowedEmailDomain(env)} email addresses can be used.`;
