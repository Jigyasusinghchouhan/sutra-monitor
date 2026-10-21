"use client";

import type { ComponentCounts } from "@/lib/api-types";
import type { Tone } from "@/lib/status";
import { Meter, Ring, SegBar, Spark } from "@/components/viz";
import { forecastLabel, hoursUntilFull } from "@/lib/forecast";

type Series = { label: string; values: number[]; warn: number; crit: number; forecast?: boolean };
type Pick = (status: "running" | "failed" | "stopped") => void;

const toneOf = (v: number, warn: number, crit: number): Tone => (v >= crit ? "critical" : v >= warn ? "warning" : "good");

function CountsPanel({ title, counts, onPick }: { title: string; counts: ComponentCounts; onPick: Pick }) {
  const healthy = counts.total === 0 ? 0 : Math.round((counts.running / counts.total) * 100);
  const tone: Tone = counts.total === 0 ? "unknown" : counts.failed > 0 ? "critical" : counts.stopped > 0 ? "warning" : "good";
  return (
    <div className={`mcard tone-${tone}`}>
      <div className="mcard-head"><span className="mcard-label">{title}</span><span className="mcard-sub">{counts.total} total</span></div>
      <div style={{ alignItems: "center", display: "flex", gap: 16, padding: "6px 0" }}>
        <Ring value={healthy} tone={tone} size={72} stroke={8}><strong className="tabular">{counts.total === 0 ? "–" : `${healthy}%`}</strong></Ring>
        <div style={{ flex: 1, minWidth: 0 }}>
          <SegBar height={10} segments={[
            { value: counts.running, tone: "good", label: "running" },
            { value: counts.stopped, tone: "warning", label: "stopped" },
            { value: counts.failed, tone: "critical", label: "failed" },
          ]} />
          <div className="mcard-foot" style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
            {(["running", "stopped", "failed"] as const).map((k) => (
              <button key={k} type="button" disabled={counts[k] === 0} onClick={() => onPick(k)} title={`Show ${k} in the table below`}
                style={{ background: "none", border: 0, color: "inherit", cursor: counts[k] === 0 ? "default" : "pointer", font: "inherit", padding: 0, textDecoration: counts[k] === 0 ? "none" : "underline dotted" }}>
                {counts[k]} {k}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function ResourcePanel({ series, rangeLabel, stepHours }: { series: Series[]; rangeLabel: string; stepHours: number }) {
  return (
    <div className="mcard">
      <div className="mcard-head"><span className="mcard-label">Peaks & averages</span><span className="mcard-sub">{rangeLabel}</span></div>
      <div style={{ display: "grid", gap: 10, paddingTop: 6 }}>
        {series.map((s) => {
          if (s.values.length === 0) return <div key={s.label} className="mcard-foot">{s.label}: no data yet</div>;
          const peak = Math.max(...s.values);
          const avg = s.values.reduce((a, b) => a + b, 0) / s.values.length;
          const tone = toneOf(peak, s.warn, s.crit);
          const eta = s.forecast ? forecastLabel(hoursUntilFull(s.values, stepHours)) : null;
          return (
            <div key={s.label} style={{ alignItems: "center", display: "grid", gap: 10, gridTemplateColumns: "64px 1fr 96px" }}>
              <span className="mcard-label">{s.label}</span>
              <div>
                <Meter value={peak} warn={s.warn} crit={s.crit} thin label={`${s.label} peak`} />
                <Spark values={s.values} tone={tone} height={22} min={0} max={100} dot={false} />
              </div>
              <span className="tabular mcard-foot" style={{ textAlign: "right" }}>peak {Math.round(peak)}% · avg {Math.round(avg)}%{eta ? <><br />{eta}</> : null}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const RANGE_HOURS: Record<string, number> = { "1H": 1, "6H": 6, "24H": 24, "7D": 168, "30D": 720 };

export function ServerInsights({ docker, services, series, rangeLabel, onPickDocker, onPickServices }: { docker: ComponentCounts; services: ComponentCounts; series: Series[]; rangeLabel: string; onPickDocker: Pick; onPickServices: Pick }) {
  return (
    <div className="mgrid" aria-label="Health at a glance">
      <CountsPanel title="Containers health" counts={docker} onPick={onPickDocker} />
      <CountsPanel title="Services health" counts={services} onPick={onPickServices} />
      <ResourcePanel series={series} rangeLabel={rangeLabel} stepHours={(RANGE_HOURS[rangeLabel] ?? 24) / Math.max(1, series[0]?.values.length ?? 1)} />
    </div>
  );
}
