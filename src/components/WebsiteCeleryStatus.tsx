"use client";

import Link from "next/link";
import type { WebsiteSummary } from "@/lib/website-summary";
import type { FlowerInstanceStatus } from "@/lib/flower-monitor";
import { isCeleryDown } from "@/lib/celery-client";
import "./website-celery-status.css";

function since(iso: string | null, now: number): string {
  if (!iso || now === 0) return "";
  const sec = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  return sec < 3600 ? `${Math.max(1, Math.floor(sec / 60))}m` : sec < 172800 ? `${Math.floor(sec / 3600)}h` : `${Math.floor(sec / 86400)}d`;
}

/** Websites and Celery workers, side by side: what is down is listed by name, what is fine is a one-line count. Unknown stays unknown. */
export function WebsiteCeleryStatus({ websites, celery, now, size = "dashboard", onlyProblems = false }: { websites: WebsiteSummary | null; celery: FlowerInstanceStatus[] | null; now: number; size?: "dashboard" | "tv"; onlyProblems?: boolean }) {
  const celeryDown = celery ? celery.filter(isCeleryDown) : [];
  const sitesTone = websites === null ? "unknown" : websites.down > 0 ? "critical" : websites.up + websites.down === 0 ? "unknown" : "good";
  const celeryTone = celery === null ? "unknown" : celery.length === 0 ? "unknown" : celeryDown.length > 0 ? "critical" : "good";
  // With onlyProblems, a card appears only when something is down or its status can't be read; all-up (or nothing configured) stays hidden.
  const showSites = !onlyProblems || sitesTone === "critical" || websites === null;
  const showCelery = !onlyProblems || celeryTone === "critical" || celery === null;
  if (!showSites && !showCelery) return null;
  return (
    <section className={`wcs wcs-${size}${showSites && showCelery ? "" : " wcs-single"}`} aria-label="Websites and Celery workers">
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

      {showCelery && <article className={`wcs-card wcs-${celeryTone}`}>
        <header>
          <h3><Link href="/celery-workers">Celery workers</Link></h3>
          <span className="wcs-big">{celery === null ? "–" : celery.length === 0 ? "none" : celeryDown.length > 0 ? `${celeryDown.length} down` : "all up"}</span>
        </header>
        <p className="wcs-sub">{celery === null ? "Celery status is unavailable right now." : celery.length === 0 ? "No Celery instances are configured." : `${celery.length - celeryDown.length} of ${celery.length} instances up`}</p>
        {celery && celery.length > 0 && (
          <ul className="wcs-list">
            {[...celery].sort((a, b) => Number(isCeleryDown(b)) - Number(isCeleryDown(a)) || a.name.localeCompare(b.name)).map((c) => {
              const bad = c.workers.filter((w) => !w.ok);
              return (
                <li key={c.name} className={isCeleryDown(c) ? undefined : "ok"}>
                  <i />
                  <b title={c.name}>{c.name}</b>
                  <span className="wcs-host">{c.environment}</span>
                  <em>{!c.httpReachable ? "Flower unreachable" : c.down ? `${bad.length || "some"} worker${bad.length === 1 ? "" : "s"} down` : `${c.workers.length} worker${c.workers.length === 1 ? "" : "s"} ok`}</em>
                  {bad.length > 0 && <span className="wcs-time" title={bad.map((w) => w.name).join(", ")}>{bad.slice(0, 2).map((w) => w.name).join(", ")}{bad.length > 2 ? "…" : ""}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </article>}
    </section>
  );
}
