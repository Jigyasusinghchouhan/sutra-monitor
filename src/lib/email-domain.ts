// Who may be given an account. By default ANY well-formed email address is accepted. An operator can restrict accounts to ONE
// domain by setting MONITOR_ALLOWED_EMAIL_DOMAIN (for example "example.com"); the match is then exact: "a@example.com" only,
// never subdomains or look-alikes. Used when creating the first administrator and when an administrator adds a user, so a typo
// or an outside address can never become a login in a restricted deployment.

/** The enforced domain, or null when accounts are not restricted. */
export const allowedEmailDomain = (env: Record<string, string | undefined> = process.env): string | null =>
  env.MONITOR_ALLOWED_EMAIL_DOMAIN?.trim().toLowerCase().replace(/^@/, "") || null;

/** True for a well-formed `name@domain` address and, when a domain restriction is configured, only for exactly that domain.
 * With a restriction this rejects look-alikes such as example.com.evil.com or evilexample.com and subdomains. */
export function isAllowedEmail(email: unknown, env: Record<string, string | undefined> = process.env): boolean {
  if (typeof email !== "string" || email.length > 254) return false;
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1 || e.indexOf("@") !== at) return false;            // exactly one @, and a name before it
  const local = e.slice(0, at);
  if (!/^[^\s@]+$/.test(local)) return false;
  const domain = e.slice(at + 1);
  const required = allowedEmailDomain(env);
  if (required) return domain === required;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain); // a dotted hostname, no trailing dot
}

export const emailDomainMessage = (env: Record<string, string | undefined> = process.env) => {
  const domain = allowedEmailDomain(env);
  return domain ? `Only @${domain} email addresses can be used.` : "Enter a valid email address.";
};
