import Link from "next/link";
import { Confirm, PageHeader, Prose, Section } from "@/components/site/PageParts";
import { pageMetadata } from "@/lib/site-metadata";

export const metadata = pageMetadata(
  "Documentation",
  "A summary of how to install, enroll agents, use and operate Sutra, with pointers to the source documents in the repository.",
  "/docs",
);

export default function DocsPage() {
  return (
    <>
      <PageHeader
        title="Documentation"
        lead="A short summary of the repository docs. The full documents live in the repo (README.md and docs/) and are not served by this site."
      />
      <Prose>
        <Section title="Installation">
          <p>Node 22 is required. From the repository root:</p>
          <pre>{`npm ci
npm run dev          # http://localhost:3000
npm run typecheck && npm run lint && npm test`}</pre>
          <p>
            Database-backed tests need a throwaway PostgreSQL and skip themselves without one. Schema changes are applied by{" "}
            <code>scripts/migrate.mjs</code>. Deploy and rollback steps are in <code>docs/RUNBOOK.md</code>; the start-here overview is{" "}
            <code>docs/PROJECT_GUIDE.md</code>.
          </p>
          <Confirm>Documentation gap: there is no consolidated first-time production install guide beyond the RUNBOOK deploy section.</Confirm>
        </Section>

        <Section title="Agent setup">
          <p>
            The agent sends outbound HTTPS heartbeats and exchanges a one-time enrollment token for a credential stored in{" "}
            <code>/var/lib/monitor-agent/credential</code>. systemd install, run on the target host from the repo root with Node 20+:
          </p>
          <pre>{`npm ci && npm run agent:build
sudo MONITOR_URL=<your dashboard URL> MONITOR_ENROLLMENT_TOKEN=<token> scripts/install-agent.sh`}</pre>
          <p>
            Check with <code>systemctl status monitor-agent</code> and <code>journalctl -u monitor-agent -f</code>. <code>MONITOR_URL</code> must be https.
            A Docker-based agent is also described in <code>docs/RUNBOOK.md</code>. Source: <code>docs/agent-install.md</code>.
          </p>
        </Section>

        <Section title="Server registration">
          <p>
            In the dashboard, create the server (Servers, Add server) or open an existing one and use its enrollment token. The token is valid for 15
            minutes and single use. Re-enrolling an existing server supersedes its old credential.
          </p>
        </Section>

        <Section title="Dashboard usage">
          <p>
            Main pages: Dashboard, Servers and server detail, Agents, Incidents, Websites, Notifications and Configuration (monitoring, thresholds,
            maintenance windows, users, audit log). <code>/status</code> is the public status page and <code>/tv</code> is the wall display. Admins can
            create revocable TV kiosk keys under Configuration, Users. See section 4 of <code>docs/PROJECT_GUIDE.md</code>.
          </p>
        </Section>

        <Section title="Monitoring">
          <p>
            Check types are website, ssl, systemd_service, systemd_timer, docker_container, pm2_process and agent_heartbeat. Agents auto-create checks for
            systemd units, containers and PM2 processes they report (never for ones an admin archived). After a configured number of consecutive failures
            the worker opens an incident; it recovers after a configured number of successes. See <code>docs/ARCHITECTURE.md</code>.
          </p>
        </Section>

        <Section title="Alerts">
          <p>
            Notifications go to Microsoft Teams, SMTP email and Power Automate; channel settings are in the dashboard and webhook/SMTP values are encrypted
            at rest. Maintenance windows suppress alerts. Variable names such as <code>MONITOR_TEAMS_WEBHOOK_URL</code> and <code>MONITOR_SMTP_*</code> are
            listed in <code>docs/PROJECT_GUIDE.md</code> section 10.
          </p>
        </Section>

        <Section title="Troubleshooting">
          <ul>
            <li>Server shows stale with a No heartbeat incident: check <code>systemctl status monitor-agent</code> and the agent journal; 401s mean the credential was revoked or expired, so issue a new enrollment token.</li>
            <li>Red MONITORING STOPPED banner: the worker is not completing cycles; inspect worker logs.</li>
            <li>Alert delivery problem: fix the channel in the dashboard and retry from the incident page.</li>
          </ul>
          <p>The full symptom table is in section 5 of <code>docs/RUNBOOK.md</code>.</p>
        </Section>

        <Section title="Security">
          <p>
            Admin and viewer roles, rate-limited login, per-server agent credentials that expire and rotate, encrypted secrets and an append-only audit
            log. MFA is designed but not implemented. See <code>docs/SECURITY.md</code> and the <Link href="/security">security</Link> page.
          </p>
        </Section>
      </Prose>
    </>
  );
}
