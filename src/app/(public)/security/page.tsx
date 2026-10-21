import Link from "next/link";
import { Confirm, PageHeader, Prose, Section } from "@/components/site/PageParts";
import { pageMetadata } from "@/lib/site-metadata";
import { SITE_NAME, siteConfig } from "@/lib/site";

export const metadata = pageMetadata("Security", "How Sutra approaches security, what is implemented, what is not, and how to report a vulnerability.", "/security");
export const dynamic = "force-dynamic";

export default function SecurityPage() {
  const { securityEmail, issuesUrl } = siteConfig();
  return (
    <>
      <PageHeader title="Security" lead={`How ${SITE_NAME} protects the data it handles, and how to tell us about a problem.`} />
      <Prose>
        <Section title="Reporting a vulnerability">
          {securityEmail
            ? <p>Email <a href={`mailto:${securityEmail}`}>{securityEmail}</a> with what you found, how to reproduce it and its impact. Please give us reasonable time to fix it before disclosing publicly, avoid accessing data that is not yours, and do not degrade the service.</p>
            : <Confirm>A security contact address has not been configured (set SITE_SECURITY_EMAIL). Until then, use the <Link href="/contact">contact page</Link> and avoid posting exploit details in public issues.</Confirm>}
          {issuesUrl && <p>Non-sensitive bugs can be filed at <a href={issuesUrl} rel="noopener noreferrer">{issuesUrl}</a>.</p>}
          <Confirm>Response-time commitments, safe-harbour wording and any bounty. None are promised here.</Confirm>
        </Section>

        <Section title="What is implemented">
          <ul>
            <li>Server-side role-based authorisation on every API route, checked by an automated test; viewers are read-only and see redacted check configuration.</li>
            <li>Session cookie that is HttpOnly, Secure and SameSite=Lax; idle and absolute session timeouts; a cap on sessions per account; password change revokes sessions.</li>
            <li>Login throttling per email and IP, designed so an attacker cannot lock out the real user, and no timing difference for unknown emails.</li>
            <li>CSRF protection on state-changing API calls through same-origin checks.</li>
            <li>SSRF protection for user-supplied URLs: private and internal ranges are blocked when saved and again when connecting, with redirects re-validated.</li>
            <li>Stored secrets encrypted at rest with AES-256-GCM and never returned by the API.</li>
            <li>Append-only audit log of sign-ins, state changes and log reads, enforced by database triggers.</li>
            <li>Agents authenticate with random, expiring, rotating credentials stored hashed, and run under a restricted systemd sandbox with strictly validated commands.</li>
            <li>TLS termination, HSTS, request limits and security headers (including a Content-Security-Policy and frame blocking) at the reverse proxy.</li>
          </ul>
          <Confirm>That the production deployment uses the reference reverse proxy configuration these items describe.</Confirm>
        </Section>

        <Section title="Known limitations">
          <ul>
            <li>Multi-factor authentication is not implemented yet; it is designed but not built.</li>
            <li>No security or compliance certification (such as SOC 2 or ISO 27001) is held or claimed.</li>
            <li>The agent runs with elevated privileges on monitored servers to restart services; this is mitigated, not eliminated. Commands are not cryptographically signed.</li>
            <li>The Content-Security-Policy still allows inline scripts and styles.</li>
            <li>Teams webhooks can acknowledge a message that is later rejected, so delivery of an alert is not guaranteed.</li>
          </ul>
        </Section>

        <Section title="Your part">
          <p>Use strong unique passwords, give people the lowest role they need, keep encryption keys backed up outside the server, and rotate webhook URLs and credentials if they are ever exposed. See the <Link href="/privacy">Privacy Policy</Link> for how data is handled.</p>
        </Section>
      </Prose>
    </>
  );
}
