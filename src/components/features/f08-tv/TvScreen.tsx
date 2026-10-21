"use client";

import "./f08.css";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import type { LiveMode } from "@/lib/useLiveUpdates";
import type { FlowerInstanceStatus } from "@/lib/flower-monitor";
import { CriticalAlertSignal } from "@/components/features/f09-alert-signal";
import { useNow } from "./useTvClock";
import { TvMessage, Wall } from "./TvWall";
import { FleetMood } from "@/components/FleetMood";
import { WebsiteCeleryStatus } from "@/components/WebsiteCeleryStatus";
import { isCeleryDown, loadCelery } from "@/lib/celery-client";
import { latestAgentVersion, pageCount, pageOf, sortServersForTv, tileHealthTone } from "./helpers";
import "./f08-wall.css";

/** The NOC wall: one screen with fleet status, every server, every failing check and the Celery workers. */
export function TvScreen() {
  return <TvBoard />;
}

function Clock({ now }: { now: number }) {
  if (now === 0) return <div className="f08-clock"><span className="f08-clock-time">--:--:--</span></div>;
  const d = new Date(now);
  return (
    <div className="f08-clock" suppressHydrationWarning>
      <span className="f08-clock-time">{d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}</span>
      <span className="f08-clock-date">{d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</span>
    </div>
  );
}

function LiveBadge({ mode, stale, detail }: { mode: LiveMode; stale: boolean; detail: string | null }) {
  const state = stale ? "stale" : mode;
  const label = stale ? "STALE" : mode === "live" ? "LIVE" : mode === "polling" ? "POLLING" : "CONNECTING";
  const title = stale
    ? `Last refresh failed: ${detail ?? "unknown error"}. Showing the last data received.`
    : mode === "live" ? "Receiving live updates." : mode === "polling" ? "Live stream unavailable; polling every few seconds." : "Connecting to the live stream…";
  return <span className={`f08-live f08-live-${state}`} title={title} role="status"><span className="f08-live-dot" />{label}</span>;
}

const THEME_KEY = "sutra-tv-theme";

/** `?theme=dark|light` wins and is remembered; otherwise the last choice on this screen; default light. */
function useTheme(): ["light" | "dark", () => void] {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("theme");
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(THEME_KEY); } catch { /* storage blocked */ }
    const pick = fromUrl === "dark" || fromUrl === "light" ? fromUrl : stored === "dark" ? "dark" : "light";
    setTheme(pick);
    if (fromUrl === "dark" || fromUrl === "light") { try { window.localStorage.setItem(THEME_KEY, fromUrl); } catch { /* ignore */ } }
  }, []);
  const toggle = () => setTheme((t) => {
    const next = t === "dark" ? "light" : "dark";
    try { window.localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
    return next;
  });
  return [theme, toggle];
}

const PER_PAGE_DEFAULT = 3;
const ROTATE_DEFAULT_SEC = 15;
const INTERACT_HOLD_MS = 45_000;

/** `?per=` (1–6 servers per screen) and `?rotate=` (seconds, 0 = off) override the defaults for this screen. */
function useWallSettings() {
  const [s, setS] = useState({ per: PER_PAGE_DEFAULT, rotate: ROTATE_DEFAULT_SEC });
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const per = Number(q.get("per")), rotate = q.get("rotate");
    setS({
      per: Number.isInteger(per) && per >= 1 && per <= 6 ? per : PER_PAGE_DEFAULT,
      rotate: rotate !== null && Number.isFinite(Number(rotate)) ? Math.min(300, Math.max(0, Math.round(Number(rotate)))) : ROTATE_DEFAULT_SEC,
    });
  }, []);
  return s;
}

function Cell({ label, value, tone = "" }: { label: string; value: string | number; tone?: "ok" | "warn" | "crit" | "" }) {
  return <div className={`f08n-cell ${tone}`}><b>{value}</b><span>{label}</span></div>;
}

function TvBoard() {
  const now = useNow();
  const summary = useLiveData(() => api.dashboardSummary(), "tv-summary");
  const servers = useLiveData(() => api.servers(), "tv-servers");
  const celery = useLiveData(loadCelery, "tv-celery");
  const websites = useLiveData(() => api.websitesSummary(), "tv-websites");
  const [theme, toggleTheme] = useTheme();
  const { per, rotate } = useWallSettings();

  const errors = [summary, servers].map((d) => d.error).filter((e): e is string => !!e);
  const stale = errors.length > 0;

  // Worst first, then by name — a failing server is always in the first pages, and the alert bar lists every one of them.
  const sorted = useMemo(() => sortServersForTv(servers.data ?? []), [servers.data]);
  const latestAgent = useMemo(() => latestAgentVersion(sorted), [sorted]);
  const pages = pageCount(sorted.length, per);

  const [page, setPage] = useState(0);
  const [paused, setPaused] = useState(false);
  const [holdUntil, setHoldUntil] = useState(0);
  const [tick, setTick] = useState(0); // seconds since the page last changed (progress bar)

  const go = useCallback((delta: number, manual: boolean) => {
    setPage((p) => (((p + delta) % pages) + pages) % pages);
    setTick(0);
    if (manual) setHoldUntil(Date.now() + INTERACT_HOLD_MS);
  }, [pages]);

  useEffect(() => { setPage((p) => Math.min(p, Math.max(0, pages - 1))); }, [pages]);
  useEffect(() => {
    if (rotate <= 0 || pages <= 1) return;
    const id = window.setInterval(() => {
      if (paused || Date.now() < holdUntil) return;
      setTick((t) => {
        if (t + 1 >= rotate) { setPage((p) => (p + 1) % pages); return 0; }
        return t + 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [rotate, pages, paused, holdUntil]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1, true);
      else if (e.key === "ArrowLeft") go(-1, true);
      else if (e.key === " ") { e.preventDefault(); setPaused((v) => !v); }
      else if (e.key === "f" || e.key === "F") { if (document.fullscreenElement) void document.exitFullscreen(); else void document.documentElement.requestFullscreen?.(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  const visible = pageOf(sorted, page, per);
  const failingServers = sorted.filter((s) => tileHealthTone(s) === "critical");
  const warningCount = sorted.filter((s) => tileHealthTone(s) === "warning").length;
  const healthyCount = sorted.filter((s) => tileHealthTone(s) === "good").length;
  const unknownCount = sorted.length - failingServers.length - warningCount - healthyCount;
  const failedChecks = sorted.reduce((a, s) => a + s.checks.failing, 0);
  const sitesDown = websites.data?.down ?? null;
  const celeryDown = celery.data ? celery.data.filter(isCeleryDown).length : null;
  const critical = failingServers.length > 0 || (sitesDown ?? 0) > 0 || (celeryDown ?? 0) > 0;
  const holding = now < holdUntil;
  const shownFrom = page * per + 1, shownTo = Math.min(sorted.length, (page + 1) * per);

  return (
    <div className={`f08-tv${critical ? " f08-tv-critical" : ""}${theme === "dark" ? " f08-dark" : ""}`}>
      <CriticalAlertSignal />
      <header className="f08-header">
        <div className="f08-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Sutra" className="f08-brand-wordmark" />
          <span className="f08-brand-tag">NOC</span>
        </div>
        <FleetMood size="compact" input={{
          loaded: servers.data !== null && summary.data !== null, servers: sorted.length, unhealthyServers: failingServers.length, openIncidents: summary.data?.incidents.open ?? 0, criticalIncidents: summary.data?.incidents.critical ?? 0,
          failingChecks: failedChecks, agentsOffline: sorted.filter((s) => s.agentStatus === "offline").length, agentsStale: sorted.filter((s) => s.agentStatus === "stale").length,
          websitesDown: sitesDown, websitesTotal: websites.data?.total ?? 0, celeryDown, monitoringOk: summary.data ? summary.data.pipeline.status === "ok" : true,
        }} />
        <div className="f08-header-right">
          <LiveBadge mode={servers.mode} stale={stale} detail={errors[0] ?? null} />
          <Clock now={now} />
          <button type="button" className="f08-theme" onClick={toggleTheme} aria-label={theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"} title="Light / dark">{theme === "dark" ? "☀" : "☾"}</button>
          <Link href="/" className="f08-exit">Exit</Link>
        </div>
      </header>

      <section className="f08n-strip" aria-label="Fleet summary">
        <Cell label="Servers" value={servers.data ? sorted.length : "–"} />
        <Cell label="Failing" value={servers.data ? failingServers.length : "–"} tone={failingServers.length > 0 ? "crit" : "ok"} />
        <Cell label="Warning" value={servers.data ? warningCount : "–"} tone={warningCount > 0 ? "warn" : "ok"} />
        <Cell label="Healthy" value={servers.data ? healthyCount : "–"} tone="ok" />
        <Cell label="No data" value={servers.data ? unknownCount : "–"} />
        <Cell label="Failed checks" value={servers.data ? failedChecks : "–"} tone={failedChecks > 0 ? "crit" : "ok"} />
        <Cell label="Websites up" value={websites.data ? `${websites.data.up}/${websites.data.total}` : "–"} tone={(sitesDown ?? 0) > 0 ? "crit" : websites.data ? "ok" : ""} />
        <Cell label="Open incidents" value={summary.data ? summary.data.incidents.open : "–"} tone={(summary.data?.incidents.open ?? 0) > 0 ? "crit" : summary.data ? "ok" : ""} />
      </section>

      {critical && (
        <div className="f08-fleet-alert-bar f08-fab-crit" role="alert">
          <div className="f08-fab-left">
            <span className="f08-fab-beacon"><span className="paged-ping" /><b>NEEDS ATTENTION</b></span>
            <span className="f08-fab-chips">
              {failingServers.map((s) => <span key={s.id} className="f08-fab-chip"><span className="f08-dot f08-dot-critical" /><b>{s.name}</b> {s.agentStatus === "offline" ? "offline" : s.failing.length === 0 ? (s.agentStatus === "stale" ? "agent stale" : "unhealthy") : `${s.failing.length} failing`}</span>)}
              {websites.data?.items.slice(0, 5).map((w) => <span key={w.checkId} className="f08-fab-chip"><span className="f08-dot f08-dot-critical" /><b>{w.name}</b> website down</span>)}
              {(sitesDown ?? 0) > 5 && <span className="f08-fab-chip">+{(sitesDown ?? 0) - 5} more websites down</span>}
              {celery.data?.filter(isCeleryDown).map((c) => <span key={c.name} className="f08-fab-chip"><span className="f08-dot f08-dot-critical" /><b>{c.name}</b> Celery {c.httpReachable ? "workers down" : "unreachable"}</span>)}
            </span>
          </div>
        </div>
      )}

      <main className="f08-stage">
        {servers.data === null
          ? (servers.error ? <TvMessage tone="critical" title="Unable to load data" detail={`${servers.error}. Retrying automatically.`} /> : <TvMessage title="Loading…" />)
          : sorted.length === 0 ? (
            // No servers: show websites/Celery only when something is down or unreadable; otherwise a plain all-clear line.
            (sitesDown ?? 1) > 0 || (celeryDown ?? 1) > 0
              ? <WebsiteCeleryStatus websites={websites.data} celery={celery.data} now={now} size="tv" onlyProblems />
              : <TvMessage tone="good" title="Everything is up" detail={`No servers are enrolled. ${websites.data?.up ?? 0} website${websites.data?.up === 1 ? "" : "s"} and ${celery.data?.length ?? 0} Celery instance${celery.data?.length === 1 ? "" : "s"} are healthy.`} />
          )
          : <Wall servers={visible} now={now} latestAgent={latestAgent} />}
      </main>

      <footer className="f08n-foot">
        <span>{sorted.length === 0 ? "No servers" : <>Servers <b>{shownFrom}–{shownTo}</b> of <b>{sorted.length}</b> · screen <b>{page + 1}</b>/<b>{pages}</b></>}</span>
        {pages > 1 && <span className="f08n-dots" aria-hidden="true">{Array.from({ length: pages }).map((_, i) => <i key={i} className={i === page ? "on" : undefined} />)}</span>}
        {rotate > 0 && pages > 1 && <span className="f08n-progress" aria-hidden="true"><i style={{ width: `${paused || holding ? 0 : Math.min(100, (tick / rotate) * 100)}%` }} /></span>}
        <span role="status">{rotate === 0 || pages <= 1 ? (pages <= 1 ? "All servers on screen" : "Rotation off") : paused ? "Paused" : holding ? "Paused — you moved it, resumes shortly" : `Next screen in ${Math.max(0, rotate - tick)}s`}</span>
        <span className="f08n-btns">
          <button type="button" onClick={() => go(-1, true)} disabled={pages <= 1} aria-label="Previous screen">‹ Prev</button>
          <button type="button" onClick={() => setPaused((v) => !v)} disabled={pages <= 1}>{paused ? "▶ Resume" : "❚❚ Pause"}</button>
          <button type="button" onClick={() => go(1, true)} disabled={pages <= 1} aria-label="Next screen">Next ›</button>
        </span>
      </footer>
    </div>
  );
}
