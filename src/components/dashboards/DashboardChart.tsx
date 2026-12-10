"use client";

import { useMemo, useState } from "react";

const COLORS = ["var(--brand)", "var(--info)", "var(--warning)", "var(--critical)", "var(--good)", "var(--unknown)"];
type Series = { label: string; points: Array<{ t: string; value: number }> };

const W = 600, H = 200, PAD = { l: 36, r: 8, t: 6, b: 18 };

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

export function DashboardChart({ series, unit }: { series: Series[]; unit: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const model = useMemo(() => {
    const all = series.flatMap((s) => s.points);
    if (!all.length) return null;
    const ts = all.map((p) => Date.parse(p.t));
    const t0 = Math.min(...ts), t1 = Math.max(...ts);
    const max = unit === "%" ? 100 : niceMax(Math.max(...all.map((p) => p.value)));
    const x = (t: number) => PAD.l + (t1 === t0 ? (W - PAD.l - PAD.r) / 2 : ((t - t0) / (t1 - t0)) * (W - PAD.l - PAD.r));
    const y = (v: number) => PAD.t + (1 - Math.min(v, max) / max) * (H - PAD.t - PAD.b);
    const times = [...new Set(ts)].sort((a, b) => a - b);
    return { t0, t1, max, x, y, times };
  }, [series, unit]);

  if (!model) return <div className="dash-tip">No data in this range.</div>;
  const { x, y, max, times, t0, t1 } = model;
  const hoverT = hover !== null ? times[hover] : null;
  const fmtTime = (ms: number) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const tip = hoverT === null ? "" : `${fmtTime(hoverT)}  ${series.map((s) => {
    const p = s.points.find((q) => Date.parse(q.t) === hoverT);
    return p ? `${s.label}: ${p.value}${unit}` : null;
  }).filter(Boolean).join("  ·  ")}`;

  return (
    <div className="dash-chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Line chart: ${series.map((s) => s.label).join(", ")}`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const t = t0 + ((e.clientX - r.left) / r.width * W - PAD.l) / (W - PAD.l - PAD.r) * (t1 - t0);
          let best = 0;
          times.forEach((v, i) => { if (Math.abs(v - t) < Math.abs(times[best] - t)) best = i; });
          setHover(best);
        }}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(max * f)} y2={y(max * f)} stroke="var(--hairline)" vectorEffect="non-scaling-stroke" />
            <text x={PAD.l - 4} y={y(max * f) + 3} textAnchor="end" fontSize="10" fill="var(--text-faint)">{Math.round(max * f)}</text>
          </g>
        ))}
        <text x={PAD.l} y={H - 4} fontSize="10" fill="var(--text-faint)">{fmtTime(t0)}</text>
        <text x={W - PAD.r} y={H - 4} fontSize="10" fill="var(--text-faint)" textAnchor="end">{fmtTime(t1)}</text>
        {series.map((s, i) => s.points.length > 0 && (
          <polyline key={s.label + i} fill="none" stroke={COLORS[i % COLORS.length]} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round"
            points={s.points.map((p) => `${x(Date.parse(p.t)).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ")} />
        ))}
        {hoverT !== null && <line x1={x(hoverT)} x2={x(hoverT)} y1={PAD.t} y2={H - PAD.b} stroke="var(--border-strong)" vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="dash-tip" aria-live="off">{tip}</div>
      {series.length > 1 && <div className="dash-legend">{series.map((s, i) => <span key={s.label + i}><i style={{ background: COLORS[i % COLORS.length] }} />{s.label}</span>)}</div>}
    </div>
  );
}
