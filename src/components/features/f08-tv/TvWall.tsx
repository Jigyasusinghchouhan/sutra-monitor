"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api-client";
import type { DockerDto, MetricsDto, ServiceDto } from "@/lib/api-types";
import type { ServerDto } from "@/lib/api-types";
import { AGENT_STATUS, HOSTING, heartbeatAgeLabel } from "@/lib/status";
import { CATEGORY_LABEL, checkTypeLabel, pct, sumCounts } from "@/lib/ui-format";
import {
  durationSince, formatUptime, isAgentOutdated, isNewFailure, sortFailingItems, tileHealthTone, type TileTone,
} from "./helpers";
import { NotificationsPausedBadge } from "@/components/NotificationsPausedBadge";
import "./f08-wall.css";

const FAILING_PAGE = 7;
const FAILING_CYCLE_SEC = 6;

export function TvMessage({ tone = "unknown", title, detail }: { tone?: TileTone; title: string; detail?: ReactNode }) {
  return (
    <div className={`f08-message f08-tone-${tone}`}>
      <div className="f08-message-title">{title}</div>
      {detail && <div className="f08-message-detail">{detail}</div>}
    </div>
  );
}

/** Seconds since the last heartbeat, ticking with `now` (falls back to the API's age before the clock starts). */
function heartbeatAge(lastHeartbeat: string | null, apiAgeSec: number | null, now: number): number | null {
  if (!lastHeartbeat || now === 0) return apiAgeSec;
  const t = Date.parse(lastHeartbeat);
  return Number.isNaN(t) ? apiAgeSec : Math.max(0, Math.round((now - t) / 1000));
}

const toneOf = (v: number | null) => (v == null ? "unknown" : v >= 90 ? "critical" : v >= 80 ? "warning" : "good");

/** A big usage gauge. No value means "No data" — never a 0. */
function Gauge({ label, value }: { label: string; value: number | null }) {
  const tone = toneOf(value);
  return (
    <div className={`f08n-gauge f08n-t-${tone}`} title={`${label}: ${value == null ? "no data" : `${Math.round(value)}%`}`}>
      <div className="f08n-gauge-top">
        <span className="f08n-gauge-label">{label}</span>
        <span className="f08n-gauge-val">{value == null ? "No data" : pct(value)}</span>
      </div>
      <div className="f08n-bar"><i style={{ width: `${Math.min(100, Math.max(0, value ?? 0))}%` }} /></div>
    </div>
  );
}

function Count({ label, running, failed, total }: { label: string; running: number; failed: number; total: number }) {
  const tone = failed > 0 ? "critical" : total === 0 ? "unknown" : "good";
  return (
    <div className={`f08n-count f08n-t-${tone}`} title={`${label}: ${running} running, ${failed} failed, ${total} total`}>
      <span className="f08n-count-num">{total === 0 ? "–" : running}</span>
      <span className="f08n-count-label">{label}{total === 0 ? " · none" : ""}</span>
      {failed > 0 && <span className="f08n-count-fail">{failed} failed</span>}
    </div>
  );
}


// ---------------------------------------------------------------------------------------------------------------
// Real detail for the cards: containers, services and the last hours of CPU / memory / disk.

type Detail = { docker: DockerDto[] | null; services: ServiceDto[] | null; metrics: MetricsDto | null; failed: boolean };

/** Loads the per-server detail for a card and refreshes it every 30 s. A failed read keeps what was already shown. */
function useServerDetail(serverId: string): Detail {
  const [d, setD] = useState<Detail>({ docker: null, services: null, metrics: null, failed: false });
  const load = useCallback(async () => {
    const [dk, sv, mt] = await Promise.allSettled([api.docker(serverId), api.services(serverId), api.metrics(serverId, "6H")]);
    setD((prev) => ({
      docker: dk.status === "fulfilled" ? dk.value.containers.filter((c) => c.monitored) : prev.docker,
      services: sv.status === "fulfilled" ? sv.value.services.filter((s) => s.monitored) : prev.services,
      metrics: mt.status === "fulfilled" ? mt.value : prev.metrics,
      failed: [dk, sv, mt].some((x) => x.status === "rejected"),
    }));
  }, [serverId]);
  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(id);
  }, [load]);
  return d;
}

/** How many rows of `rowPx` fit in the element — so lists show only complete rows and fill the space. */
function useFitRows(rowPx: number): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [rows, setRows] = useState(4);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const fit = () => setRows(Math.max(1, Math.floor(el.clientHeight / (rowPx * parseFloat(getComputedStyle(el).fontSize)))));
    fit();
    const ro = new ResizeObserver(fit); ro.observe(el);
    return () => ro.disconnect();
  }, [rowPx]);
  return [ref, rows];
}

const STATUS_RANK: Record<string, number> = { failed: 0, stopped: 1, running: 2 };

function Inventory({ title, items, unavailable }: { title: string; items: Array<{ name: string; status: string }> | null; unavailable: boolean }) {
  const [ref, rows] = useFitRows(1.75);
  const sorted = useMemo(() => [...(items ?? [])].sort((a, b) => (STATUS_RANK[a.status] ?? 3) - (STATUS_RANK[b.status] ?? 3) || a.name.localeCompare(b.name)), [items]);
  const room = Math.max(1, rows - 1);
  const shown = sorted.length > rows ? sorted.slice(0, room) : sorted;
  return (
    <div className="f08n-inv">
      <div className="f08n-inv-head"><b>{title}</b><span>{items === null ? (unavailable ? "unavailable" : "loading…") : `${items.length} total`}</span></div>
      <div className="f08n-inv-list" ref={ref}>
        {items !== null && items.length === 0 && <span className="f08n-muted">None reported by the agent</span>}
        {shown.map((i) => <div key={i.name} className={`f08n-inv-row f08n-s-${i.status}`} title={`${i.name}: ${i.status}`}><i /><span>{i.name}</span>{i.status !== "running" && <em>{i.status}</em>}</div>)}
        {sorted.length > shown.length && <div className="f08n-muted">+{sorted.length - shown.length} more running</div>}
      </div>
    </div>
  );
}

const LINES: Array<{ key: "cpuPercent" | "memPercent" | "diskPercent"; label: string; cls: string }> = [
  { key: "cpuPercent", label: "CPU", cls: "c1" }, { key: "memPercent", label: "Memory", cls: "c2" }, { key: "diskPercent", label: "Disk", cls: "c3" },
];

/** CPU / memory / disk over the last 6 hours. Gaps stay gaps; with too few samples it says so instead of drawing a line. */
function Trend({ metrics, unavailable }: { metrics: MetricsDto | null; unavailable: boolean }) {
  const pts = metrics?.trend ?? [];
  const enough = pts.length >= 3;
  const W = 300, H = 100;
  const x = (i: number) => (pts.length <= 1 ? 0 : (i / (pts.length - 1)) * W);
  const y = (v: number) => H - (Math.min(100, Math.max(0, v)) / 100) * H;
  return (
    <div className="f08n-trend">
      <div className="f08n-inv-head"><b>Last 6 hours</b><span className="f08n-legend">{LINES.map((l) => <em key={l.key} className={l.cls}>{l.label}</em>)}</span></div>
      {!enough ? <div className="f08n-muted f08n-trend-empty">{metrics === null ? (unavailable ? "Trend unavailable" : "Loading…") : "Not enough samples yet to draw a trend"}</div> : (
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="CPU, memory and disk over the last 6 hours">
          {[25, 50, 75].map((g) => <line key={g} x1="0" x2={W} y1={y(g)} y2={y(g)} className="f08n-grid-line" />)}
          {LINES.map((l) => {
            let d = ""; let pen = false;
            pts.forEach((pt, i) => { const v = pt[l.key]; if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)} `; pen = true; });
            return <path key={l.key} d={d} className={`f08n-line ${l.cls}`} vectorEffect="non-scaling-stroke" />;
          })}
        </svg>
      )}
    </div>
  );
}

/** One server filling a third of the screen: everything shown is real data from the API. */
export function ServerTvCard({ server: r, now, latestAgent }: { server: ServerDto; now: number; latestAgent: string | null }) {
  const tone = tileHealthTone(r);
  const agent = AGENT_STATUS[r.agentStatus];
  const age = heartbeatAge(r.lastHeartbeat, r.heartbeatAgeSec, now);
  const outdated = isAgentOutdated(r.agent.version, latestAgent);
  const svc = sumCounts(r.services, r.processes);
  const failing = useMemo(() => sortFailingItems(r.failing.map((f) => ({ ...f, serverId: r.id, serverName: r.name, environment: r.environment })), now), [r, now]);
  const newCount = failing.filter((f) => isNewFailure(f.since, now)).length;
  const cats = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of failing) m.set(f.category, (m.get(f.category) ?? 0) + 1);
    return [...m.entries()].map(([c, n]) => `${n} ${CATEGORY_LABEL[c as keyof typeof CATEGORY_LABEL] ?? c}`).join(" · ");
  }, [failing]);

  const pages = Math.max(1, Math.ceil(failing.length / FAILING_PAGE));
  const [fp, setFp] = useState(0);
  useEffect(() => {
    if (pages <= 1) return;
    const id = window.setInterval(() => setFp((p) => (p + 1) % pages), FAILING_CYCLE_SEC * 1000);
    return () => window.clearInterval(id);
  }, [pages]);
  const page = Math.min(fp, pages - 1);
  const visible = failing.slice(page * FAILING_PAGE, (page + 1) * FAILING_PAGE);

  const stateLabel = tone === "critical" ? (r.agentStatus === "offline" ? "OFFLINE" : failing.length === 0 ? (r.agentStatus === "stale" ? "STALE" : "UNHEALTHY") : "FAILING") : tone === "warning" ? "WARNING" : tone === "unknown" ? "NO DATA" : "HEALTHY";
  const detail = useServerDetail(r.id);
  const lastCheck = r.lastHealthCheckAt && now > 0 ? Math.max(0, Math.round((now - Date.parse(r.lastHealthCheckAt)) / 1000)) : null;

  return (
    <article className={`f08n-card f08n-t-${tone}`} aria-label={`${r.name}: ${stateLabel}`}>
      <header className="f08n-head">
        <span className="f08n-dot" aria-hidden="true" />
        <div className="f08n-title">
          <h2 title={r.name}>{r.name}</h2>
          <div className="f08n-sub">
            <span className="mono">{r.agent.ip ?? r.hostLabel}</span>
            <span className="f08n-pill">{HOSTING[r.environment]?.label ?? r.environment}</span>
            <NotificationsPausedBadge schedule={r.notificationSchedule} compact />
          </div>
        </div>
        <span className="f08n-state">{stateLabel}</span>
      </header>

      <div className="f08n-agent">
        <span className={`f08n-agent-status f08n-a-${r.agentStatus}`}>{agent.label}</span>
        <span>♥ {heartbeatAgeLabel(age)}</span>
        {r.agent.version && <span className={outdated ? "f08n-outdated" : undefined} title={outdated ? `Fleet latest is v${latestAgent}` : undefined}>agent v{r.agent.version}{outdated ? " ⬆ update" : ""}</span>}
        {r.agent.uptimeSec ? <span>up {formatUptime(r.agent.uptimeSec)}</span> : null}
      </div>

      <div className="f08n-gauges">
        <Gauge label="CPU" value={r.cpuPercent} />
        <Gauge label="Memory" value={r.memPercent} />
        <Gauge label="Disk" value={r.diskPercent} />
      </div>

      <div className="f08n-counts">
        <Count label="Docker" running={r.docker.running} failed={r.docker.failed} total={r.docker.total} />
        <Count label="Services" running={svc.running} failed={svc.failed} total={svc.total} />
        <Count label="Databases" running={r.databases.running} failed={r.databases.failed} total={r.databases.total} />
        <div className={`f08n-count f08n-t-${r.checks.failing > 0 ? "critical" : r.checks.active === 0 ? "unknown" : "good"}`} title="Active checks passing / active">
          <span className="f08n-count-num">{r.checks.active === 0 ? "–" : `${r.checks.passing}/${r.checks.active}`}</span>
          <span className="f08n-count-label">Checks{r.checks.active === 0 ? " · none" : " passing"}</span>
          {r.crashLooping > 0 && <span className="f08n-count-fail">⟳ {r.crashLooping} looping</span>}
        </div>
      </div>

      <section className="f08n-body" aria-label={`Failing checks on ${r.name}`}>
        {failing.length > 0 ? (
          <>
            <div className="f08n-body-head">
              <b>FAILING NOW</b><span>{failing.length} check{failing.length === 1 ? "" : "s"}</span>
              {newCount > 0 && <span className="f08n-new">{newCount} NEW</span>}
              {cats && <span className="f08n-cats">{cats}</span>}
              {pages > 1 && <span className="f08n-pg">page {page + 1}/{pages}</span>}
            </div>
            <ul className="f08n-fail-list">
              {visible.map((f) => (
                <li key={f.checkId} className={f.acknowledged || f.snoozed ? "is-quiet" : undefined}>
                  <span className="f08n-fail-name mono" title={f.name}>{f.name}</span>
                  <span className="f08n-fail-type">{checkTypeLabel(f.checkType)}</span>
                  {isNewFailure(f.since, now) && <span className="f08n-new">NEW</span>}
                  {f.acknowledged && <span className="f08n-tag">ACK</span>}
                  {f.snoozed && <span className="f08n-tag">SNOOZED</span>}
                  <span className="f08n-fail-time">{f.since ? durationSince(f.since, now) : "–"}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <dl className="f08n-facts">
            <div><dt>Checks</dt><dd>{r.checks.active === 0 ? "None active" : `${r.checks.passing} of ${r.checks.active} passing`}</dd></div>
            <div><dt>Last check</dt><dd>{lastCheck === null ? "never" : lastCheck < 60 ? `${lastCheck}s ago` : `${Math.round(lastCheck / 60)}m ago`}</dd></div>
            <div><dt>Probe interval</dt><dd>every {r.checkIntervalSec}s</dd></div>
            {r.agent.os && <div><dt>Platform</dt><dd>{r.agent.os}</dd></div>}
            {r.agent.hostname && <div><dt>Hostname</dt><dd className="mono">{r.agent.hostname}</dd></div>}
            {r.agent.memMb ? <div><dt>Agent memory</dt><dd>{r.agent.memMb} MB</dd></div> : null}
            {r.agent.lastError && <div className="f08n-wide"><dt>Agent error</dt><dd>{r.agent.lastError}</dd></div>}
            {r.processes.total > 0 && <div><dt>PM2</dt><dd>{r.processes.running} running · {r.processes.failed} failed</dd></div>}
            <div className="f08n-wide f08n-ok-line">{tone === "good" ? "All required checks are passing." : tone === "unknown" ? "Not enough data to judge this server." : "Heartbeat is late — values may be out of date."}</div>
          </dl>
        )}
      </section>

      <Trend metrics={detail.metrics} unavailable={detail.failed} />
      <div className="f08n-invs">
        <Inventory title="Docker containers" items={detail.docker} unavailable={detail.failed} />
        <Inventory title="Services" items={detail.services} unavailable={detail.failed} />
      </div>
    </article>
  );
}

/** The wall: `perPage` servers side by side, filling the whole stage. */
export function Wall({ servers, now, latestAgent }: { servers: ServerDto[]; now: number; latestAgent: string | null }) {
  if (servers.length === 0) return <TvMessage title="No servers on this page" detail="Enroll servers with the Sutra monitoring agent to see them here." />;
  return (
    <div className="f08n-grid" style={{ gridTemplateColumns: `repeat(${servers.length}, minmax(0, 1fr))` }}>
      {servers.map((s) => <ServerTvCard key={s.id} server={s} now={now} latestAgent={latestAgent} />)}
    </div>
  );
}
