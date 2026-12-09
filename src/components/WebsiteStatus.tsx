"use client";

import Link from "next/link";
import type { WebsiteSummary } from "@/lib/website-summary";
import "./website-status.css";

function since(iso: string | null, now: number): string {
  if (!iso || now === 0) return "";
  const sec = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  return sec < 3600 ? `${Math.max(1, Math.floor(sec / 60))}m` : sec < 172800 ? `${Math.floor(sec / 3600)}h` : `${Math.floor(sec / 86400)}d`;
}

/** Websites: what is down is listed by name, what is fine is a one-line count. Unknown stays unknown. */
export function WebsiteStatus({ websites, now, size = "dashboard", onlyProblems = false }: { websites: WebsiteSummary | null; now: number; size?: "dashboard" | "tv"; onlyProblems?: boolean }) {
  const sitesTone = websites === null ? "unknown" : websites.down > 0 ? "critical" : websites.up + websites.down === 0 ? "unknown" : "good";
  // With onlyProblems, a card appears only when something is down or its status can't be read; all-up (or nothing configured) stays hidden.
  const showSites = !onlyProblems || sitesTone === "critical" || websites === null;
  if (!showSites) return null;
  return (
    <section className={`wcs wcs-${size} wcs-single`} aria-label="Websites">
      {showSites && <article className={`wcs-card wcs-${sitesTone}`}>
        <header>
          <h3><Link href="/websites">Websites</Link></h3>
          <span className="wcs-big">{websites === null ? "–" : websites.up + websites.down === 0 ? "none" : websites.down > 0 ? `${websites.down} down` : "all up"}</span>
        </header>
        <p className="wcs-sub">
          {websites === null ? "Website status is unavailable right now." : `${websites.up} of ${websites.up + websites.down} measured sites up${websites.paused ? ` · ${websites.paused} paused` : ""}${websites.unknown ? ` · ${websites.unknown} not checked yet` : ""}`}
          {websites?.sslSoonest && websites.sslSoonest.daysRemaining <= 30 ? ` · SSL ${websites.sslSoonest.name} expires in ${websites.sslSoonest.daysRemaining}d` : ""}
        </p>
        {websites && websites.items.length > 0 && (
          <ul className="wcs-list">
            {websites.items.slice(0, size === "tv" ? 12 : 6).map((w) => (
              <li key={w.checkId} className={w.acknowledged || w.snoozed ? "quiet" : undefined}>
                <i />
                <b title={w.name}>{w.name}</b>
                <span className="wcs-host">{w.host}</span>
                <em>{w.statusCode ? `HTTP ${w.statusCode}` : w.error ?? "no response"}</em>
                <span className="wcs-time">{since(w.since, now)}</span>
              </li>
            ))}
            {websites.items.length > (size === "tv" ? 12 : 6) && <li className="wcs-more">+{websites.items.length - (size === "tv" ? 12 : 6)} more down</li>}
          </ul>
        )}
      </article>}

    </section>
  );
}
