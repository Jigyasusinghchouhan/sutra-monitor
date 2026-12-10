import Link from "next/link";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SITE_NAME } from "@/lib/site";

// Footer product links come from runtime environment variables, so never prerender this layout at build time.
export const dynamic = "force-dynamic";

const nav = [
  { href: "/features", label: "Features" },
  { href: "/status", label: "Status" },
  { href: "/docs", label: "Docs" },
  { href: "/open-source", label: "Open Source" },
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
];

const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-[var(--surface-1)] focus:px-3 focus:py-2 focus:text-sm focus:text-[var(--text-primary)]">Skip to content</a>
      <header className="border-b border-[var(--border)] bg-[var(--surface-1)]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-6 py-3">
          <Link href="/about" className={`flex items-center gap-2 rounded-sm font-semibold text-[var(--text-primary)] ${focus}`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- no next/image optimizer in this self-hosted image */}
            <img src="/favicon.svg" alt="" width={28} height={28} />
            {SITE_NAME}
          </Link>
          <nav aria-label="Primary" className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
            {nav.map((n) => <Link key={n.href} href={n.href} className={`rounded-sm text-[var(--text-secondary)] hover:text-[var(--accent)] ${focus}`}>{n.label}</Link>)}
            <Link href="/login" className={`rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-hover)] ${focus}`}>Sign in</Link>
          </nav>
        </div>
      </header>
      <main id="main" className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}
