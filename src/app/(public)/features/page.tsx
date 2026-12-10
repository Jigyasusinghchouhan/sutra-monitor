import Link from "next/link";
import { PageHeader, Pill, Prose, Section } from "@/components/site/PageParts";
import { pageMetadata } from "@/lib/site-metadata";

export const metadata = pageMetadata(
  "Features",
  "What Sutra monitors today and what is still planned: servers, containers, services, websites, incidents, alerts, status page, TV mode and audit log.",
  "/features",
);

const implemented: { name: string; desc: string }[] = [
  { name: "Server inventory", desc: "Servers list with health, and a per-server detail page with checks and configuration." },
  { name: "Agent health", desc: "Agents page showing status, version, last heartbeat and last error; a missing heartbeat raises an incident." },
  { name: "Host CPU, memory and storage", desc: "Reported by the agent, with thresholds and a disk-full forecast." },
  { name: "systemd units", desc: "Services and timers are inventoried and checked; stock OS units are ignored by default." },
  { name: "Docker inventory and stats", desc: "Containers, images, networks and volumes, plus per-container stats." },
  { name: "PM2 processes", desc: "PM2 processes are monitored per user when the agent has host access." },
  { name: "Website and SSL checks", desc: "HTTP and certificate-expiry probes run by the worker." },
  { name: "Incidents", desc: "Open, acknowledged and resolved states, escalation, reports and post-mortems." },
  { name: "Notifications", desc: "Delivery through Microsoft Teams, SMTP email and Power Automate, with a delivery log." },
  { name: "Maintenance windows", desc: "Scheduled windows that suppress alerts, with a suppression log." },
  { name: "Public status page", desc: "Available without login at /status." },
  { name: "TV mode", desc: "A wall display at /tv, with revocable read-only kiosk keys." },
  { name: "Role-based access", desc: "Admin and viewer roles; routes check a named permission." },
  { name: "Audit log", desc: "Append-only record of state-changing actions." },
  { name: "Logs on request", desc: "An admin can request logs from a server through its agent." },
  { name: "Saved views", desc: "Save and reuse list filters." },
  { name: "Docker network inventory and AWS network metrics", desc: "Docker network names and drivers are inventoried, and AWS EC2 NetworkIn/NetworkOut are read from CloudWatch." },
];

const planned: { name: string; desc: string }[] = [
  { name: "Multi-factor authentication (MFA)", desc: "Designed in docs/SECURITY.md (TOTP and recovery codes) but not implemented." },
  { name: "Host network throughput metrics", desc: "No code collecting per-host network traffic from the agent was found; treat as unverified and not available." },
];

function List({ items, kind }: { items: typeof implemented; kind: "implemented" | "planned" }) {
  return (
    <ul className="!space-y-3">
      {items.map((f) => (
        <li key={f.name} className="!ml-0 !list-none rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">{f.name}</h3>
            <Pill kind={kind} />
          </div>
          <p className="mt-1">{f.desc}</p>
        </li>
      ))}
    </ul>
  );
}

export default function FeaturesPage() {
  return (
    <>
      <PageHeader title="Features" lead="What Sutra does today, and what is planned but not yet built." />
      <Prose>
        <Section title="Implemented">
          <List items={implemented} kind="implemented" />
        </Section>
        <Section title="Planned or unverified">
          <List items={planned} kind="planned" />
          <p>
            Setup steps are on the <Link href="/docs">documentation</Link> page; security controls are described on the <Link href="/security">security</Link> page.
          </p>
        </Section>
      </Prose>
    </>
  );
}
