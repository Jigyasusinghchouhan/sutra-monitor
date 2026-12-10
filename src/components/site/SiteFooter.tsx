import Link from "next/link";
import { PARENT_COMPANY, SITE_CATEGORY, SITE_HEADLINE, SITE_NAME, productLinks } from "@/lib/site";

const linkCls =
  "rounded-sm text-[var(--text-secondary)] underline-offset-4 hover:text-[var(--accent)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";

const resources = [
  { href: "/docs", label: "Documentation" },
  { href: "/features", label: "Features" },
  { href: "/open-source", label: "Open Source" },
  { href: "/security", label: "Security" },
  { href: "/contact", label: "Contact" },
];
const legal = [
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/terms", label: "Terms of Service" },
];

function ProductItem({ name, href, current }: { name: string; href?: string; current?: boolean }) {
  if (!href) return <span className="text-[var(--text-secondary)]">{name}</span>;
  const external = /^https?:/.test(href);
  return (
    <Link href={href} className={linkCls} aria-current={current ? "page" : undefined}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
      {name}{external && <span className="sr-only"> (opens in a new tab)</span>}
    </Link>
  );
}

/** Shared footer for the public pages. Server component: product URLs are read at request time. */
export function SiteFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="border-t border-[var(--border)] bg-[var(--surface-1)]" aria-label="Site footer">
      <div className="mx-auto grid max-w-6xl gap-8 px-6 py-10 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr]">
        <div>
          <p className="text-lg font-semibold text-[var(--accent)]">{SITE_NAME}</p>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">{SITE_CATEGORY}</p>
          <p className="mt-1 text-sm italic text-[var(--text-secondary)]">{SITE_HEADLINE}</p>
          <p className="mt-4 text-sm text-[var(--text-secondary)]">A product by <strong className="font-semibold text-[var(--text-primary)]">{PARENT_COMPANY}</strong></p>
          <p className="text-sm text-[var(--text-secondary)]">Building meaningful technology in India.</p>
        </div>
        <nav aria-label="Products">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">Products</h2>
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {productLinks().map((p) => <li key={p.name}><ProductItem {...p} /></li>)}
          </ul>
        </nav>
        <nav aria-label="Resources">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">Resources</h2>
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {resources.map((l) => <li key={l.href}><Link href={l.href} className={linkCls}>{l.label}</Link></li>)}
          </ul>
        </nav>
        <nav aria-label="Legal">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">Legal</h2>
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {legal.map((l) => <li key={l.href}><Link href={l.href} className={linkCls}>{l.label}</Link></li>)}
          </ul>
        </nav>
      </div>
      <div className="border-t border-[var(--border)]">
        <div className="mx-auto flex max-w-6xl flex-col gap-1 px-6 py-4 text-xs text-[var(--text-secondary)] sm:flex-row sm:items-center sm:justify-between">
          <p>© {year} {PARENT_COMPANY}. All rights reserved.</p>
          <p>Proudly built in India <span role="img" aria-label="India">🇮🇳</span></p>
        </div>
      </div>
    </footer>
  );
}

/** Compact variant for the login screen. */
export function CompactFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="px-6 py-4 text-center text-xs text-[var(--text-secondary)]">
      <p>© {year} {PARENT_COMPANY}. All rights reserved.</p>
      <p className="mt-0.5">{SITE_NAME} · {SITE_HEADLINE}</p>
    </footer>
  );
}
