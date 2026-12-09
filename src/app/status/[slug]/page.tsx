import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getPublicStatusPage, type PublicStatusPage } from "@/lib/status-pages";

// Public, unauthenticated, rendered per request from a 30 s in-process cache (see lib/status-pages.ts).
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

const OVERALL: Record<PublicStatusPage["overall"], { label: string; color: string; wash: string }> = {
  operational: { label: "All systems operational", color: "var(--good-text)", wash: "var(--good-wash)" },
  down: { label: "Service disruption", color: "var(--critical-text)", wash: "var(--critical-wash)" },
  unknown: { label: "Status partially unknown", color: "var(--text-secondary)", wash: "var(--surface-2)" },
  empty: { label: "No services listed yet", color: "var(--text-secondary)", wash: "var(--surface-2)" },
};
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(2)}%`);

export default async function PublicStatusSlugPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const h = await headers();
  const limited = rateLimit(`status-page:${clientIp({ headers: h } as unknown as Request)}`, 60, 60_000);
  if (!limited.ok) return <main style={{ padding: 40, textAlign: "center" }}>Too many requests. Please try again in {limited.retryAfterSec} seconds.</main>;

  let page: PublicStatusPage | null;
  try { page = await getPublicStatusPage(slug); } catch { return <main style={{ padding: 40, textAlign: "center" }}>Status is temporarily unavailable. Please try again shortly.</main>; }
  if (!page) notFound();
  const o = OVERALL[page.overall];

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)" }}>
      <main style={{ maxWidth: 820, margin: "0 auto", padding: "32px 20px 64px" }}>
        <h1 style={{ fontSize: 24, margin: "0 0 4px" }}>{page.title}</h1>
        {page.description && <p style={{ color: "var(--text-secondary)", margin: "0 0 20px" }}>{page.description}</p>}
        <div role="status" style={{ background: o.wash, color: o.color, border: "1px solid var(--border)", borderRadius: "var(--radius-lg)", padding: "18px 22px", fontWeight: 700, marginBottom: 24 }}>{o.label}</div>

        <section aria-label="Services" style={{ background: "var(--surface-1)", border: "1px solid var(--border)", borderRadius: "var(--radius-lg)", marginBottom: 28 }}>
          {page.items.map((item, i) => (
            <div key={i} style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", padding: "14px 18px", borderTop: i === 0 ? "none" : "1px solid var(--border)" }}>
              <strong style={{ flex: "1 1 200px" }}>{item.name}</strong>
              <span className="mono" style={{ fontSize: 12, color: "var(--text-secondary)" }}>30d {pct(item.uptimePct30d)} &middot; 90d {pct(item.uptimePct90d)}</span>
              <span style={{ fontWeight: 600, color: item.status === "operational" ? "var(--good-text)" : item.status === "down" ? "var(--critical-text)" : "var(--text-faint)" }}>
                {item.status === "operational" ? "Operational" : item.status === "down" ? "Down" : "Unknown"}
              </span>
            </div>
          ))}
          {page.items.length === 0 && <div style={{ padding: 24, color: "var(--text-faint)", textAlign: "center" }}>Nothing to show.</div>}
        </section>

        <h2 style={{ fontSize: 16, margin: "0 0 10px" }}>Recent incidents</h2>
        {page.incidents.length === 0 && <p style={{ color: "var(--text-faint)" }}>No incidents in the last 14 days.</p>}
        {page.incidents.map((inc, i) => (
          <article key={i} style={{ background: "var(--surface-1)", border: "1px solid var(--border)", borderRadius: "var(--radius-lg)", padding: "14px 18px", marginBottom: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <strong>{inc.name}</strong>
              <span style={{ fontWeight: 600, color: inc.state === "ongoing" ? "var(--critical-text)" : "var(--good-text)" }}>{inc.state === "ongoing" ? "Ongoing" : "Resolved"}</span>
            </div>
            <div className="mono" style={{ fontSize: 11.5, color: "var(--text-faint)", margin: "4px 0 8px" }}>
              Started <time dateTime={inc.openedAt}>{new Date(inc.openedAt).toUTCString()}</time>
              {inc.resolvedAt && <> &middot; Resolved <time dateTime={inc.resolvedAt}>{new Date(inc.resolvedAt).toUTCString()}</time></>}
            </div>
            {inc.updates.map((u, j) => (
              <p key={j} style={{ margin: "6px 0 0", fontSize: 13 }}>
                <span className="mono" style={{ color: "var(--text-faint)", fontSize: 11 }}>{new Date(u.at).toUTCString()}</span><br />{u.body}
              </p>
            ))}
          </article>
        ))}
        <p style={{ fontSize: 11.5, color: "var(--text-faint)", marginTop: 24 }}>Updated <time dateTime={page.generatedAt}>{new Date(page.generatedAt).toUTCString()}</time></p>
      </main>
    </div>
  );
}
