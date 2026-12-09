import Link from "next/link";
import { Confirm, PageHeader, Prose, Section } from "@/components/site/PageParts";
import { pageMetadata } from "@/lib/site-metadata";
import { SITE_NAME, siteConfig } from "@/lib/site";

export const metadata = pageMetadata(
  "Open Source",
  "Sutra's open-source approach, plus where to find the repository, contribution guide, issue tracker and license when they are published.",
  "/open-source",
);

export default function OpenSourcePage() {
  const { repoUrl, licenseUrl, contributingUrl, issuesUrl, securityEmail } = siteConfig();
  const links = [
    { label: "Source repository", href: repoUrl },
    { label: "Contributing guide", href: contributingUrl },
    { label: "Issue tracker", href: issuesUrl },
    { label: "License", href: licenseUrl },
  ].filter((l): l is { label: string; href: string } => Boolean(l.href));

  return (
    <>
      <PageHeader title="Open source" lead={`${SITE_NAME} is positioned as open-source infrastructure monitoring.`} />
      <Prose>
        <Section title="Philosophy">
          <p>
            Monitoring should be something you can read, run and adapt. {SITE_NAME} keeps its design documented in the repository (architecture, runbook
            and security model) and enforces conventions in tests: every API route declares a permission, every state-changing route writes an audit
            entry, and schema changes are new numbered migrations.
          </p>
        </Section>

        <Section title="Repository and contribution links">
          {links.length > 0 ? (
            <ul>
              {links.map((l) => (
                <li key={l.label}>
                  {l.label}: <a href={l.href} rel="noopener noreferrer">{l.href}</a>
                </li>
              ))}
            </ul>
          ) : (
            <Confirm>Repository, contributing, issue tracker and license links have not been configured for this site yet.</Confirm>
          )}
        </Section>

        <Section title="License">
          <Confirm>No license file is published in the repository yet, so no open-source license can be stated. The owner must choose and add one.</Confirm>
        </Section>

        <Section title="Security reporting">
          {securityEmail ? (
            <p>
              Report vulnerabilities to <a href={`mailto:${securityEmail}`}>{securityEmail}</a>.
            </p>
          ) : (
            <Confirm>No security contact has been configured.</Confirm>
          )}
          <p>
            See the <Link href="/security">security</Link> page for how the product handles security.
          </p>
        </Section>
      </Prose>
    </>
  );
}
