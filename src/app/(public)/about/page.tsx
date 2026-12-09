import Link from "next/link";
import { PageHeader, Prose, Section } from "@/components/site/PageParts";
import { pageMetadata } from "@/lib/site-metadata";
import { PARENT_COMPANY, SITE_NAME, SITE_TAGLINE, siteConfig } from "@/lib/site";

export const metadata = pageMetadata(
  "About",
  "Sutra is an infrastructure monitoring tool: a Linux agent on each server reports to one central dashboard, with incidents, notifications and a public status page.",
  "/about",
);

export default function AboutPage() {
  const { repoUrl } = siteConfig();
  return (
    <>
      <PageHeader title={`About ${SITE_NAME}`} lead={SITE_TAGLINE} />
      <Prose>
        <Section title="What Sutra is">
          <p>
            {SITE_NAME} is an infrastructure-monitoring tool built by {PARENT_COMPANY}. It is a Next.js dashboard and API, a background worker that
            evaluates checks and delivers alerts, and a Linux agent that reports host, Docker, systemd and PM2 state. Data is stored in PostgreSQL.
          </p>
          <p>It is designed to answer three questions quickly: what is broken right now, since when, and how do I get to the logs.</p>
        </Section>

        <Section title="Problems it solves">
          <ul>
            <li>One place to see the health of every server instead of logging in to each one.</li>
            <li>Automatic incidents when a check keeps failing, with how long it has been down and acknowledge/resolve tracking.</li>
            <li>Notifications to Microsoft Teams, email (SMTP) and Power Automate when incidents open or recover.</li>
            <li>A public status page and a wall display for operations teams.</li>
            <li>An append-only audit log of state-changing actions, and role-based access (admin and viewer).</li>
          </ul>
        </Section>

        <Section title="How it is built">
          <p>
            A small agent runs on each monitored Linux server. It sends outbound HTTPS heartbeats, so no inbound access to the server is needed.
            Requests pass through nginx to the Next.js web application, which writes to PostgreSQL. A separate worker evaluates checks, opens and
            closes incidents, probes websites and SSL certificates, and sends notifications.
          </p>
          <pre>{`agent (systemd or container) --HTTPS--> nginx --> web (Next.js) --> PostgreSQL
                                                  worker --> Teams / SMTP / Power Automate`}</pre>
          <p>
            See <Link href="/features">Features</Link> for what is implemented and planned, and <Link href="/docs">Documentation</Link> for setup.
          </p>
        </Section>

        <Section title="Open-source vision">
          <p>
            {SITE_NAME} is positioned as open-source infrastructure monitoring. Read more on the <Link href="/open-source">open source</Link> page,
            including the current licensing status.
          </p>
          {repoUrl && (
            <p>
              Source repository: <a href={repoUrl} rel="noopener noreferrer">{repoUrl}</a>
            </p>
          )}
        </Section>
      </Prose>
    </>
  );
}
