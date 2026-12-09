"use client";

import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { formatUptimePct, overallUptime, uptimeTone, type UptimeTone } from "@/lib/features/f05-uptime";
import { UptimeBar } from "@/components/features/f05-uptime-strip/UptimeStrip";
import { TrendChart } from "@/components/viz";

const TONE_COLOR: Record<UptimeTone, string> = { good: "var(--good)", warning: "var(--warning)", critical: "var(--critical)", unknown: "var(--surface-3)" };
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** Server-wide 24 h health strip, response-time trend and 30-day uptime heatmap, all from the hourly rollups. */
export function ServerTrends({ serverId }: { serverId: string }) {
  const { data, error } = useLiveData(() => api.rollups(serverId, 30), `rollups:${serverId}`);
  if (!data) return error ? <div className="banner banner-warning" role="status">Health trends unavailable: {error}</div> : null;

  const hourly = data.hourly.map((p) => ({ hour: p.at, okPct: p.okPct, samples: p.samples }));
  const lat = data.hourly.map((p) => p.avgLatencyMs).filter((v): v is number => v !== null);
  const latMax = Math.max(100, ...lat) * 1.1;
  const latAvg = lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null;
  const dailyOverall = overallUptime(data.daily.map((p) => ({ hour: p.at, okPct: p.okPct, samples: p.samples })));

  return (
    <div className="mgrid" aria-label="Health trends">
      <div className="mcard">
        <div className="mcard-head"><span className="mcard-label">Health · last 24 hours</span><span className="mcard-sub">each block = 1 hour</span></div>
        <div style={{ padding: "10px 0 4px" }}><UptimeBar points={hourly} label="Server health" /></div>
        <div className="mcard-foot">Worst hour shows where it broke; grey = no data.</div>
      </div>
      <div className="mcard">
        <div className="mcard-head"><span className="mcard-label">Response time · 24 hours</span><span className="mcard-sub">{latAvg === null ? "no data" : `avg ${latAvg} ms`}</span></div>
        <TrendChart values={lat} tone="info" height={84} min={0} max={latMax} unit=" ms" />
        <div className="mcard-foot">Mean check latency per hour</div>
      </div>
      <div className="mcard">
        <div className="mcard-head"><span className="mcard-label">Uptime · {data.daily.length} days</span><span className="mcard-sub">{formatUptimePct(dailyOverall)}</span></div>
        <div role="img" aria-label={`Daily uptime, ${formatUptimePct(dailyOverall)} overall`} style={{ display: "grid", gap: 3, gridTemplateColumns: "repeat(auto-fill, minmax(14px, 1fr))", paddingTop: 10 }}>
          {data.daily.map((p) => (
            <span key={p.at} title={`${fmtDay(p.at)} · ${p.okPct === null ? "no data" : formatUptimePct(p.okPct)}`}
              style={{ aspectRatio: "1", background: TONE_COLOR[uptimeTone(p.okPct)], borderRadius: 3, opacity: p.okPct === null ? 0.6 : 1 }} />
          ))}
        </div>
        <div className="mcard-foot" style={{ marginTop: 8 }}>Green ≥ 99% · amber ≥ 90% · red below</div>
      </div>
    </div>
  );
}
