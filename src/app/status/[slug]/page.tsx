import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getPublicStatusPage, type PublicIncident, type PublicItem, type PublicStatusPage } from "@/lib/status-pages";
import { SITE_NAME } from "@/lib/site";

// Public, unauthenticated, rendered per request from a 30 s in-process cache (see lib/status-pages.ts).
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

type Tone = "good" | "critical" | "unknown";
const OVERALL: Record<PublicStatusPage["overall"], { label: string; detail: string; tone: Tone; mark: string }> = {
  operational: { label: "All systems operational", detail: "Every listed service is responding normally.", tone: "good", mark: "✓" },
  down: { label: "Service disruption", detail: "One or more services are currently failing.", tone: "critical", mark: "!" },
  unknown: { label: "Status partially unknown", detail: "Some services have not reported a recent result.", tone: "unknown", mark: "?" },
  empty: { label: "No services listed yet", detail: "The operator has not added any services to this page.", tone: "unknown", mark: "–" },
};
const ITEM: Record<PublicItem["status"], { label: string; tone: Tone; mark: string }> = {
  operational: { label: "Operational", tone: "good", mark: "✓" },
  down: { label: "Down", tone: "critical", mark: "✕" },
  unknown: { label: "Unknown", tone: "unknown", mark: "?" },
};
const toneVar = (t: Tone, k: "text" | "wash" | "border" | "solid") =>
  `var(--${t === "unknown" ? "unknown" : t}${k === "solid" ? "" : `-${k}`})`;

const pct = (v: number | null) => (v === null ? "No data" : `${v.toFixed(2)}%`);
const when = (iso: string) => new Date(iso).toUTCString().replace(" GMT", " UTC");

function Panel({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <section aria-label={label} className="mb-8 overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-1)] shadow-[var(--shadow-card)]">
      {children}
    </section>
  );
}

function UptimeMeter({ value, label }: { value: number | null; label: string }) {
  const w = value === null ? 0 : Math.max(0, Math.min(100, value));
  const tone: Tone = value === null ? "unknown" : value >= 99 ? "good" : value >= 95 ? "unknown" : "critical";
  return (
    <div className="min-w-[8.5rem] flex-1">
      <div className="flex items-baseline justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
        <span>{label}</span><span className="mono font-semibold text-[var(--text-primary)]">{pct(value)}</span>
      </div>
      <div role="img" aria-label={`${label} uptime ${pct(value)}`} className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--surface-3)]">
        <div className="h-full rounded-full" style={{ width: `${w}%`, background: toneVar(tone, "solid") }} />
      </div>
    </div>
  );
}

function Incident({ inc }: { inc: PublicIncident }) {
  const ongoing = inc.state === "ongoing";
  const tone: Tone = ongoing ? "critical" : "good";
  return (
    <article className="border-t border-[var(--border)] px-5 py-4 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">{inc.name}</h3>
        <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold"
          style={{ color: toneVar(tone, "text"), background: toneVar(tone, "wash"), borderColor: toneVar(tone, "border") }}>
          <span aria-hidden="true">{ongoing ? "!" : "✓"}</span>{ongoing ? "Ongoing" : "Resolved"}
        </span>
      </div>
      <p className="mono mt-1 text-[11.5px] text-[var(--text-secondary)]">
        Started <time dateTime={inc.openedAt}>{when(inc.openedAt)}</time>
        {inc.resolvedAt && <> &middot; Resolved <time dateTime={inc.resolvedAt}>{when(inc.resolvedAt)}</time></>}
      </p>
      {inc.updates.length > 0 ? (
        <ol className="mt-3 space-y-3 border-l-2 border-[var(--border-strong)] pl-4">
          {inc.updates.map((u, j) => (
            <li key={j} className="text-sm text-[var(--text-primary)]">
              <time className="mono block text-[11px] text-[var(--text-secondary)]" dateTime={u.at}>{when(u.at)}</time>
              <span className="whitespace-pre-line">{u.body}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-2 text-xs text-[var(--text-secondary)]">No public updates have been posted for this incident.</p>
      )}
    </article>
  );
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <main className="grid min-h-screen place-items-center bg-[var(--bg)] px-6 text-center">
      <div><h1 className="text-xl font-semibold text-[var(--text-primary)]">{title}</h1><p className="mt-2 text-sm text-[var(--text-secondary)]">{body}</p></div>
    </main>
  );
}

export default async function PublicStatusSlugPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const h = await headers();
  const limited = rateLimit(`status-page:${clientIp({ headers: h } as unknown as Request)}`, 60, 60_000);
  if (!limited.ok) return <Message title="Too many requests" body={`Please try again in ${limited.retryAfterSec} seconds.`} />;

  let page: PublicStatusPage | null;
  try { page = await getPublicStatusPage(slug); } catch { return <Message title="Status temporarily unavailable" body="Please try again shortly." />; }
  if (!page) notFound();
  const o = OVERALL[page.overall];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text-primary)]">
      <main className="mx-auto max-w-3xl px-5 pb-16 pt-10">
        <h1 className="text-2xl font-bold tracking-tight">{page.title}</h1>
        {page.description && <p className="mt-1 text-sm text-[var(--text-secondary)]">{page.description}</p>}

        <div role="status" className="mt-6 mb-8 flex items-center gap-4 rounded-[var(--radius-lg)] border px-5 py-5"
          style={{ background: toneVar(o.tone, "wash"), borderColor: toneVar(o.tone, "border") }}>
          <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-lg font-bold text-white" style={{ background: toneVar(o.tone, "solid") }}>{o.mark}</span>
          <div>
            <p className="text-lg font-bold" style={{ color: toneVar(o.tone, "text") }}>{o.label}</p>
            <p className="text-sm text-[var(--text-secondary)]">{o.detail}</p>
          </div>
        </div>

        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-[var(--text-secondary)]">Services</h2>
        <Panel label="Services">
          {page.items.length === 0 ? (
            <p className="px-5 py-10 text-center text-sm text-[var(--text-secondary)]">No services are listed on this page yet.</p>
          ) : (
            <ul>
              {page.items.map((item, i) => {
                const s = ITEM[item.status];
                return (
                  <li key={i} className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-[var(--border)] px-5 py-4 first:border-t-0">
                    <div className="flex min-w-[10rem] flex-[1_1_12rem] items-center justify-between gap-3">
                      <span className="font-semibold">{item.name}</span>
                      <span className="inline-flex items-center gap-1.5 text-sm font-semibold" style={{ color: toneVar(s.tone, "text") }}>
                        <span aria-hidden="true" className="grid h-5 w-5 place-items-center rounded-full text-[11px] text-white" style={{ background: toneVar(s.tone, "solid") }}>{s.mark}</span>{s.label}
                      </span>
                    </div>
                    <div className="flex flex-[2_1_18rem] flex-wrap gap-4">
                      <UptimeMeter value={item.uptimePct30d} label="Last 30 days" />
                      <UptimeMeter value={item.uptimePct90d} label="Last 90 days" />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-[var(--text-secondary)]">Incident history</h2>
        <Panel label="Incident history">
          {page.incidents.length === 0
            ? <p className="px-5 py-10 text-center text-sm text-[var(--text-secondary)]">No incidents in the last 14 days.</p>
            : page.incidents.map((inc, i) => <Incident key={i} inc={inc} />)}
        </Panel>

        <footer className="mt-10 flex flex-wrap justify-between gap-2 text-xs text-[var(--text-secondary)]">
          <p>Updated <time dateTime={page.generatedAt}>{when(page.generatedAt)}</time></p>
          <p>Powered by {SITE_NAME}, open-source infrastructure monitoring</p>
        </footer>
      </main>
    </div>
  );
}
