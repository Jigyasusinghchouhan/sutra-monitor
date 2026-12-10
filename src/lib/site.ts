// Single source of truth for public-site identity and externally configured links. Nothing here is guessed:
// optional links come from environment variables and the UI omits (or renders as plain text) whatever is unset.

export const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
export const SITE_NAME = "Sutra";
export const REPO_URL = "https://github.com/Jigyasusinghchouhan/sutra-monitor";
export const SITE_CATEGORY = "Open-Source Infrastructure Monitoring";
export const SITE_HEADLINE = "Every node, connected.";
export const SITE_TAGLINE = "One dashboard. All your servers. Complete infrastructure visibility.";
/** Who operates this deployment, shown in the public footer and legal pages. Set SITE_OPERATOR_NAME to your organisation. */
export const PARENT_COMPANY = process.env.SITE_OPERATOR_NAME?.trim() || "the Sutra Monitor contributors";

/** Trimmed env value, or undefined when unset/blank. */
function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}
/** Only http(s) URLs are accepted for link variables. */
function envUrl(name: string): string | undefined {
  const v = env(name);
  if (!v) return undefined;
  try { const u = new URL(v); return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined; } catch { return undefined; }
}

export type ProductLink = { name: string; href?: string; current?: boolean };

/** Sutra is this site. BreezeStay and Dhrishti use the URLs supplied by the owner; SITE_BREEZESTAY_URL / SITE_DHRISHTI_URL override them. */

export function productLinks(): ProductLink[] {
  return [
    // Sister products appear only when the operator configures their URLs.
    ...(envUrl("SITE_BREEZESTAY_URL") ? [{ name: "BreezeStay", href: envUrl("SITE_BREEZESTAY_URL") }] : []),
    ...(envUrl("SITE_DHRISHTI_URL") ? [{ name: "Dhrishti", href: envUrl("SITE_DHRISHTI_URL") }] : []),
    { name: "Sutra", href: "/", current: true },
  ];
}

/** Optional, operator-configured public contact points. Undefined means "not configured". */
export function siteConfig() {
  return {
    repoUrl: envUrl("SITE_REPO_URL") ?? REPO_URL,
    licenseUrl: envUrl("SITE_LICENSE_URL"),
    contributingUrl: envUrl("SITE_CONTRIBUTING_URL"),
    issuesUrl: envUrl("SITE_ISSUES_URL"),
    securityEmail: env("SITE_SECURITY_EMAIL"),
    contactEmail: env("SITE_CONTACT_EMAIL"),
    privacyEmail: env("SITE_PRIVACY_EMAIL") ?? env("SITE_CONTACT_EMAIL"),
  };
}

export const absoluteUrl = (path: string) => `${SITE_URL}${path === "/" ? "" : path}`;
