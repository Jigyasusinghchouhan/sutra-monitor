import Link from "next/link";
import { Confirm, PageHeader, Prose, Section } from "@/components/site/PageParts";
import { pageMetadata } from "@/lib/site-metadata";
import { PARENT_COMPANY, SITE_NAME, siteConfig } from "@/lib/site";

export const metadata = pageMetadata("Privacy Policy", "What personal data Sutra processes, why, how long it is kept, and how to reach us about it.", "/privacy");
export const dynamic = "force-dynamic";

export default function PrivacyPage() {
  const { privacyEmail } = siteConfig();
  return (
    <>
      <PageHeader title="Privacy Policy" lead={`How ${SITE_NAME} handles personal data. This page describes what the software does; it is not a substitute for your organisation's own review.`} />
      <Prose>
        <Confirm>Legal entity operating this site (the product is associated with {PARENT_COMPANY}), registered address, and the effective date of this policy.</Confirm>

        <Section title="Website visitors">
          <p>The public pages (home, features, docs, about, contact, legal) do not require an account. The site does not include third-party analytics, advertising or tracking scripts, and the public pages do not set cookies for visitors who do not sign in. Like any web server, the hosting stack may keep standard request logs (such as IP address and requested URL) for operations and abuse prevention.</p>
          <p>If you use the contact form, the name, email address, subject and message you enter are sent by email to the site operator so they can reply. The form is rate-limited per IP address. The application does not store message contents in its database and does not write them to its logs.</p>
          <Confirm>Retention of contact emails in the operator&apos;s mailbox, and the web server or reverse proxy log retention period in production.</Confirm>
        </Section>

        <Section title="Accounts">
          <p>Accounts are created by an administrator; there is no public sign-up. For each account we store an email address, a role (viewer or admin), a salted password hash (never the password), and session records. Sessions use an HttpOnly, Secure, SameSite=Lax cookie, expire after inactivity and after an absolute lifetime, and are revoked when the password changes.</p>
          <p>Sign-in attempts are recorded (email and IP address) to throttle password guessing. An append-only audit log records sign-in events, state changes and log reads together with the acting account and the caller&apos;s IP address.</p>
        </Section>

        <Section title="Server telemetry, logs and diagnostics">
          <p>Sutra monitors servers and websites that its operators connect. An agent on a monitored server reports health data such as resource metrics, service and container status, and check results. Operators can also request logs from monitored servers (for example service journals); those requests are recorded in the audit log. Logs and diagnostics can contain whatever the monitored software writes, so operators are responsible for what they choose to monitor and view.</p>
        </Section>

        <Section title="Retention and deletion">
          <p>The software removes data automatically. Defaults, each adjustable by the operator through <code>RETENTION_*</code> settings:</p>
          <ul>
            <li>Raw check results: 3 days; hourly uptime and latency rollups: 400 days</li>
            <li>Resource metrics: 30 days; sign-in attempts: 30 days</li>
            <li>Notifications: 180 days; resolved incidents: 730 days</li>
            <li>Audit log: 400 days (the database refuses earlier purges)</li>
            <li>Sessions: removed one day after expiry</li>
          </ul>
          <Confirm>The retention periods actually configured in production, and the process for handling deletion, access or correction requests for account data.</Confirm>
        </Section>

        <Section title="Access control and security">
          <p>Access is role-based and enforced on the server for every API route. Stored secrets such as notification credentials are encrypted at rest with AES-256-GCM and are never returned by the API. See the <Link href="/security">security page</Link> for more, including what is not yet implemented.</p>
        </Section>

        <Section title="Third parties">
          <p>Sutra does not send data to analytics or advertising providers. Operators may configure notification destinations: Microsoft Teams webhooks, Power Automate flows and an SMTP mail server. When configured, alert content (such as check names, status and summaries) is sent to those services, which have their own privacy terms. The contact form uses the SMTP server the operator configures for it.</p>
          <Confirm>The hosting provider and region for the production deployment, and any processors the operator has added.</Confirm>
        </Section>

        <Section title="Your choices and contact">
          <p>Depending on where you live you may have rights to access, correct or delete your personal data. {privacyEmail
            ? <>Contact <a href={`mailto:${privacyEmail}`}>{privacyEmail}</a> about privacy questions.</>
            : <>Use the <Link href="/contact">contact page</Link> for privacy questions.</>}</p>
          {!privacyEmail && <Confirm>A dedicated privacy contact address (set SITE_PRIVACY_EMAIL).</Confirm>}
          <Confirm>Applicable data-protection law and any legal basis statements, which need legal review.</Confirm>
        </Section>

        <Section title="Changes">
          <p>We may update this policy as the software changes. The effective date will be shown here once confirmed.</p>
        </Section>
      </Prose>
    </>
  );
}
