import Link from "next/link";
import { pageMetadata } from "@/lib/site-metadata";
import { REPO_URL, SITE_HEADLINE, SITE_NAME, SITE_TAGLINE, siteConfig } from "@/lib/site";

export const metadata = pageMetadata(
  "Open-source infrastructure monitoring",
  "Sutra is open-source infrastructure monitoring: one dashboard for Linux, Windows, macOS, Docker, BSD and network devices. Apache-2.0 open core, running in five minutes.",
  "/about",
);

const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";
const btn = `inline-flex items-center rounded-lg px-4 py-2.5 text-sm font-semibold ${focus}`;

const targets = [
  { name: "Linux", note: "Agent with host, systemd, PM2 and Docker inventory" },
  { name: "Windows", note: "Agent reporting host and service inventory" },
  { name: "macOS", note: "Agent reporting host inventory" },
  { name: "Docker", note: "Containers and images, per host" },
  { name: "BSD, Unix and embedded", note: "Lightweight reporting for hosts that run no full agent" },
  { name: "Network devices", note: "Switches, routers and appliances through checks" },
];

const quickstart = `git clone ${REPO_URL}.git
cd sutra-monitor
node scripts/dev-setup.mjs --seed
npm run dev`;

export default function AboutPage() {
  const { contributingUrl, issuesUrl } = siteConfig();
  const contributing = contributingUrl ?? `${REPO_URL}/blob/main/CONTRIBUTING.md`;
  const security = `${REPO_URL}/blob/main/SECURITY.md`;
  const matrix = `${REPO_URL}/blob/main/docs/SUPPORT_MATRIX.md`;
  const ext = { target: "_blank", rel: "noopener noreferrer" } as const;
  const link = `rounded-sm text-[var(--accent)] underline underline-offset-4 ${focus}`;

  return (
    <>
      <section className="border-b border-[var(--border)] bg-[var(--surface-1)]">
        <div className="mx-auto max-w-5xl px-6 py-16 sm:py-24">
          <p className="text-xs font-semibold uppercase tracking-widest text-[var(--accent)]">Open-source infrastructure monitoring</p>
          <h1 className="mt-3 text-4xl font-bold tracking-tight text-[var(--text-primary)] sm:text-6xl">{SITE_HEADLINE}</h1>
          <p className="mt-5 max-w-2xl text-lg text-[var(--text-secondary)]">
            {SITE_TAGLINE} {SITE_NAME} gives you servers, containers, websites and network gear in one place, with incidents, alerts and public status pages.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href={REPO_URL} {...ext} className={`${btn} bg-[var(--accent)] text-[var(--text-on-accent)] hover:bg-[var(--accent-hover)]`}>
              View on GitHub<span className="sr-only"> (opens in a new tab)</span>
            </a>
            <a href="#quickstart" className={`${btn} border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--surface-2)]`}>Run it in 5 minutes</a>
            <Link href="/status" className={`${btn} text-[var(--text-secondary)] hover:text-[var(--accent)]`}>Status page</Link>
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-5xl space-y-16 px-6 py-14">
        <section aria-labelledby="monitors">
          <h2 id="monitors" className="text-2xl font-semibold text-[var(--text-primary)]">What it monitors</h2>
          <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {targets.map((t) => (
              <li key={t.name} className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-1)] p-4">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">{t.name}</h3>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">{t.note}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="quickstart" aria-labelledby="qs" className="scroll-mt-6">
          <h2 id="qs" className="text-2xl font-semibold text-[var(--text-primary)]">Run it in 5 minutes</h2>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">Needs Node.js and a local PostgreSQL. The setup script prepares the environment and loads sample monitoring data.</p>
          <pre tabIndex={0} aria-label="Quick start commands" className={`mono mt-4 overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-2)] p-4 text-sm leading-7 text-[var(--text-primary)] ${focus}`}><code>{quickstart}</code></pre>
          <p className="mt-3 text-sm text-[var(--text-secondary)]">Then open the printed local address and sign in. Full setup lives in the <Link href="/docs" className={link}>documentation</Link>.</p>
        </section>

        <section aria-labelledby="matrix">
          <h2 id="matrix" className="text-2xl font-semibold text-[var(--text-primary)]">Support matrix</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--text-secondary)]">
            Operating systems differ in what an agent can report. The support matrix lists, per platform, what is implemented, what is partial and what is planned, so you know before you deploy.
          </p>
          <p className="mt-3"><a href={matrix} {...ext} className={`text-sm ${link}`}>Read SUPPORT_MATRIX.md on GitHub<span className="sr-only"> (opens in a new tab)</span></a></p>
        </section>

        <section aria-labelledby="oc" className="rounded-[var(--radius-lg)] border border-[var(--accent-border)] bg-[var(--accent-wash)] p-6">
          <h2 id="oc" className="text-xl font-semibold text-[var(--text-primary)]">Open core, Apache-2.0</h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-[var(--text-secondary)]">
            The core of {SITE_NAME} is licensed under Apache-2.0: read it, run it, change it, self-host it. The architecture, runbook and security model are documented in the repository, and conventions such as per-route permissions and audit logging are enforced by tests.
          </p>
          <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <li><a href={REPO_URL} {...ext} className={link}>GitHub<span className="sr-only"> (opens in a new tab)</span></a></li>
            <li><a href={contributing} {...ext} className={link}>Contributing<span className="sr-only"> (opens in a new tab)</span></a></li>
            <li><a href={security} {...ext} className={link}>Security policy<span className="sr-only"> (opens in a new tab)</span></a></li>
            {issuesUrl && <li><a href={issuesUrl} {...ext} className={link}>Issues<span className="sr-only"> (opens in a new tab)</span></a></li>}
            <li><Link href="/open-source" className={link}>About the project</Link></li>
          </ul>
        </section>
      </div>
    </>
  );
}
