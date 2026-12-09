import Link from "next/link";
import { Confirm, PageHeader, Prose, Section } from "@/components/site/PageParts";
import { pageMetadata } from "@/lib/site-metadata";
import { SITE_NAME, siteConfig } from "@/lib/site";

export const metadata = pageMetadata("Terms of Service", "The terms for using the Sutra website and hosted monitoring dashboard.", "/terms");
export const dynamic = "force-dynamic";

export default function TermsPage() {
  const { licenseUrl } = siteConfig();
  return (
    <>
      <PageHeader title="Terms of Service" lead={`Terms for using the ${SITE_NAME} website and dashboard. Draft pending legal review.`} />
      <Prose>
        <Confirm>Legal entity offering the service, governing law and jurisdiction, and the effective date. This page has not been reviewed by a lawyer.</Confirm>

        <Section title="Acceptable use">
          <p>Use the service lawfully. Do not attempt to gain unauthorised access, probe or disrupt the service or other users, bypass rate limits or access controls, or use it to attack third parties.</p>
        </Section>

        <Section title="Authorisation to monitor">
          <p>You may add only servers, websites and services that you own or are explicitly permitted to monitor and, where agents or commands are used, to administer. You are responsible for the permissions that allow Sutra to check them or restart services on them.</p>
        </Section>

        <Section title="Accounts">
          <p>Accounts are created by an administrator and limited to addresses at the company email domain; there is no public registration. Keep your credentials confidential, tell an administrator if you suspect misuse, and do not share accounts. Administrators may change roles, revoke sessions or disable accounts.</p>
        </Section>

        <Section title="Availability">
          <p>The service is provided as is and may be interrupted for maintenance or by failures. Alerts depend on external services (for example a Teams webhook may accept a message without a person seeing it), so do not rely on Sutra as your only safeguard.</p>
          <Confirm>Any uptime commitment or support terms. None are promised here.</Confirm>
        </Section>

        <Section title="Intellectual property and open-source licence">
          <p>These site terms govern use of the website and the hosted service only. They are separate from any licence that applies to the Sutra source code. At the time of writing, the repository does not contain a licence file, so no open-source licence is granted by this page.{licenseUrl ? <> The operator links a licence at <a href={licenseUrl} rel="noopener noreferrer">{licenseUrl}</a>.</> : null}</p>
          <p>The name, logo and site content remain the property of their owners.</p>
          <Confirm>The licence under which the source is released (if any) and ownership of the trademarks and logo. See the <Link href="/open-source">Open Source page</Link>.</Confirm>
        </Section>

        <Section title="Limitation of liability">
          <p>To the extent permitted by law, the operators are not liable for indirect or consequential loss, or for loss arising from missed or delayed alerts, monitoring gaps or service restarts you initiate.</p>
          <Confirm>Liability cap and warranty disclaimers: legal review required before relying on this section.</Confirm>
        </Section>

        <Section title="Termination and changes">
          <p>We may suspend or end access for breach of these terms or to protect the service. You may stop using it at any time. We may update these terms; continued use after the effective date of a change means you accept it. See also the <Link href="/privacy">Privacy Policy</Link>.</p>
        </Section>
      </Prose>
    </>
  );
}
