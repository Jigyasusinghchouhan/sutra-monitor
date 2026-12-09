"use client";

// Lightweight inline-SVG / CSS visualisations shared by every page. No chart dependency.
import { useId, type ReactNode } from "react";
import type { Tone } from "@/lib/status";

export const TONE_VAR: Record<Tone, string> = { good: "var(--good)", warning: "var(--warning)", critical: "var(--critical)", info: "var(--info)", unknown: "var(--unknown)" };
const ACCENT = "var(--accent)";
const colorOf = (tone?: Tone | "accent") => (tone === "accent" || !tone ? ACCENT : TONE_VAR[tone]);

/** Fluid area sparkline. Stretches to its container width; stroke stays 1.5px thanks to non-scaling-stroke. */
export function Spark({ values, tone = "accent", height = 32, fill = true, min, max, label, dot = true }: { values: number[]; tone?: Tone | "accent"; height?: number; fill?: boolean; min?: number; max?: number; label?: string; dot?: boolean }) {
  const uid = useId().replace(/:/g, "");
  if (values.length < 2) return <div className="spark-empty" style={{ height }} aria-hidden="true" />;
  const W = 100, pad = 3;
  const lo = min ?? Math.min(...values), hi = max ?? Math.max(...values), range = Math.max(hi - lo, 1e-6);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * W, height - pad - ((Math.min(Math.max(v, lo), hi) - lo) / range) * (height - pad * 2)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const c = colorOf(tone);
  const last = pts[pts.length - 1];
  return (
    <div className="spark-wrap" style={{ height }}>
      <svg viewBox={`0 0 ${W} ${height}`} width="100%" height={height} preserveAspectRatio="none" role="img" aria-label={label ?? "Trend"} className="spark-svg">
        <defs>
          <linearGradient id={`sg${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={c} stopOpacity=".36" />
            <stop offset="50%" stopColor={c} stopOpacity=".12" />
            <stop offset="100%" stopColor={c} stopOpacity="0" />
          </linearGradient>
          <filter id={`sgGlow${uid}`} x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="1" stdDeviation="1.5" floodColor={c} floodOpacity="0.4" />
          </filter>
        </defs>
        {fill && <path d={`${line} L${W},${height} L0,${height} Z`} fill={`url(#sg${uid})`} />}
        <path d={line} fill="none" stroke={c} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" filter={`url(#sgGlow${uid})`} />
        {dot && (
          <>
            <circle cx={last[0]} cy={last[1]} r="4" fill={c} opacity="0.3" className="trend-pulse-ring" />
            <circle cx={last[0]} cy={last[1]} r="2" fill={c} stroke="var(--surface-1)" strokeWidth="0.8" />
          </>
        )}
      </svg>
      {dot && <span className="spark-dot" style={{ background: c, top: `${(last[1] / height) * 100}%` }} />}
    </div>
  );
}

/** Segmented horizontal bar (e.g. healthy / unhealthy / unknown). Zero segments are dropped. */
export function SegBar({ segments, height = 8, label }: { segments: Array<{ value: number; tone: Tone; label: string }>; height?: number; label?: string }) {
  const total = segments.reduce((a, s) => a + s.value, 0);
  if (total === 0) return <div className="segbar" style={{ height }}><span style={{ flex: 1, background: "var(--surface-3)" }} /></div>;
  return (
    <div className="segbar" style={{ height }} role="img" aria-label={label ?? segments.map((s) => `${s.value} ${s.label}`).join(", ")}>
      {segments.filter((s) => s.value > 0).map((s) => <span key={s.label} style={{ flex: s.value, background: TONE_VAR[s.tone] }} title={`${s.value} ${s.label}`} />)}
    </div>
  );
}

/** Thin resource meter with warn / crit notches. `value` is a percentage. */
export function Meter({ value, warn = 80, crit = 90, label, thin }: { value: number | null | undefined; warn?: number; crit?: number; label?: string; thin?: boolean }) {
  const v = value ?? 0;
  const tone: Tone = value == null ? "unknown" : v >= crit ? "critical" : v >= warn ? "warning" : "good";
  return (
    <span className={`meter ${thin ? "thin" : ""}`} role="img" aria-label={`${label ?? "Value"} ${value == null ? "no data" : `${Math.round(v)}%`}`}>
      <span className="meter-fill" style={{ width: `${Math.min(100, Math.max(0, v))}%`, background: value == null ? "transparent" : TONE_VAR[tone] }} />
    </span>
  );
}

/** Donut ring with centre content. */
export function Ring({ value, tone = "good", size = 56, stroke = 6, children }: { value: number; tone?: Tone; size?: number; stroke?: number; children?: ReactNode }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, v = Math.min(100, Math.max(0, value));
  return (
    <span className="donut" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-3)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={TONE_VAR[tone]} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} style={{ transition: "stroke-dasharray .6s ease" }} />
      </svg>
      <span className="donut-centre">{children}</span>
    </span>
  );
}

/** Column chart with one tone (or per-bar tones), axis captions and hover titles. */
export function Bars({ values, labels, tone = "accent", height = 80, tones, captions }: { values: number[]; labels?: string[]; tone?: Tone | "accent"; height?: number; tones?: Array<Tone | "accent">; captions?: [string, string] }) {
  const max = Math.max(...values, 1);
  return (
    <div>
      <div className="bars" style={{ height }} role="img" aria-label="Bar chart">
        {values.map((v, i) => (
          <span key={i} className="bar-col" title={`${labels?.[i] ?? i + 1}: ${v}`}>
            <span className={`bar ${v === 0 ? "zero" : ""}`} style={{ height: `${v === 0 ? 3 : Math.max(8, (v / max) * 100)}%`, background: v === 0 ? undefined : colorOf(tones?.[i] ?? tone) }} />
          </span>
        ))}
      </div>
      {captions && <div className="chart-caption"><span>{captions[0]}</span><span>{captions[1]}</span></div>}
    </div>
  );
}

/**
 * Stacked bar chart: each day is several tone-coloured segments on top of each other (critical/warning/good/…),
 * so severity mix is visible at a glance — not just "N incidents" but "how bad". Each segment gets a subtle
 * top-to-bottom gradient (same recipe as AreaChart's fill) rather than a flat fill, to match the card look.
 */
export function StackedBars({ series, labels, height = 80, captions, legend }: {
  series: Array<{ tone: Tone | "accent"; values: number[] }>;
  labels?: string[];
  height?: number;
  captions?: [string, string];
  legend?: Array<{ tone: Tone | "accent"; label: string }>;
}) {
  const len = Math.max(0, ...series.map((s) => s.values.length));
  const totals = Array.from({ length: len }, (_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const max = Math.max(...totals, 1);
  return (
    <div>
      <div className="bars stacked-bars" style={{ height }} role="img" aria-label="Stacked bar chart by severity">
        {Array.from({ length: len }, (_, i) => {
          const total = totals[i];
          const title = `${labels?.[i] ?? i + 1}: ${total}${series.map((s) => ` · ${s.values[i] ?? 0}`).join("")}`;
          return (
            <span key={i} className="bar-col" title={title}>
              <span className={`bar-stack ${total === 0 ? "zero" : ""}`} style={{ height: `${total === 0 ? 3 : Math.max(8, (total / max) * 100)}%` }}>
                {series.map((s, si) => {
                  const v = s.values[i] ?? 0;
                  if (v === 0) return null;
                  const color = colorOf(s.tone);
                  return <span key={si} className="bar-seg" style={{ flex: v, background: `linear-gradient(180deg, color-mix(in srgb, ${color} 92%, white 8%), ${color})` }} />;
                })}
              </span>
            </span>
          );
        })}
      </div>
      {captions && <div className="chart-caption"><span>{captions[0]}</span><span>{captions[1]}</span></div>}
      {legend && (
        <div className="chart-legend">
          {legend.map((l) => <span key={l.label} className="chart-legend-item"><span className="dot" style={{ background: colorOf(l.tone) }} />{l.label}</span>)}
        </div>
      )}
    </div>
  );
}

/** Area chart with optional warn / crit threshold lines (percent scale 0-100 by default). */
export function TrendChart({ values, tone = "accent", height = 84, warn, crit, min = 0, max = 100, unit = "%" }: { values: number[]; tone?: Tone | "accent"; height?: number; warn?: number; crit?: number; min?: number; max?: number; unit?: string }) {
  const uid = useId().replace(/:/g, "");
  const c = colorOf(tone);
  const W = 100, pad = 4, range = Math.max(max - min, 1e-6);
  const y = (v: number) => height - pad - ((Math.min(Math.max(v, min), max) - min) / range) * (height - pad * 2);
  if (values.length < 2) return <div className="trend-empty" style={{ height }}>Not enough data yet</div>;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * W, y(v)] as const);
  const line = pts.map(([x, yy], i) => `${i ? "L" : "M"}${x.toFixed(2)},${yy.toFixed(2)}`).join(" ");
  const last = pts[pts.length - 1];
  const latestVal = values[values.length - 1];
  const topPct = (v: number) => `${(y(v) / height) * 100}%`;
  return (
    <div className="trend" style={{ height }}>
      <svg viewBox={`0 0 ${W} ${height}`} width="100%" height={height} preserveAspectRatio="none" role="img" aria-label={`Trend, latest ${Math.round(latestVal)}${unit}`}>
        <defs>
          <linearGradient id={`tg${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={c} stopOpacity=".38" />
            <stop offset="50%" stopColor={c} stopOpacity=".12" />
            <stop offset="100%" stopColor={c} stopOpacity="0.0" />
          </linearGradient>
          <filter id={`tgGlow${uid}`} x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="1" stdDeviation="2" floodColor={c} floodOpacity="0.45" />
          </filter>
        </defs>
        {warn != null && crit != null && (
          <rect x="0" y={Math.min(y(warn), y(crit))} width={W} height={Math.abs(y(warn) - y(crit))} fill="var(--critical)" opacity="0.05" />
        )}
        {[0.5].map((f) => <line key={f} x1="0" x2={W} y1={y(min + range * f)} y2={y(min + range * f)} stroke="var(--hairline)" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
        {warn != null && <line x1="0" x2={W} y1={y(warn)} y2={y(warn)} stroke="var(--warning)" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" opacity=".85" />}
        {crit != null && <line x1="0" x2={W} y1={y(crit)} y2={y(crit)} stroke="var(--critical)" strokeWidth="1.2" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" opacity=".9" />}
        <path d={`${line} L${W},${height} L0,${height} Z`} fill={`url(#tg${uid})`} />
        <path d={line} fill="none" stroke={c} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" filter={`url(#tgGlow${uid})`} />
        <circle cx={last[0]} cy={last[1]} r="5" fill={c} opacity="0.3" className="trend-pulse-ring" />
        <circle cx={last[0]} cy={last[1]} r="2.5" fill={c} stroke="var(--surface-1)" strokeWidth="1" />
      </svg>
      {warn != null && <span className="trend-tag warn" style={{ top: topPct(warn) }}>WARN {warn}</span>}
      {crit != null && <span className="trend-tag crit" style={{ top: topPct(crit) }}>CRIT {crit}</span>}
      <span className="trend-live-badge mono" style={{ top: `${(last[1] / height) * 100}%` }}>
        {Math.round(latestVal)}{unit}
      </span>
    </div>
  );
}

/** Dot + text status marker (replaces heavy pills in dense lists). */
export function Dot({ tone, pulse }: { tone: Tone; pulse?: boolean }) {
  return <span className={`sdot sdot-${tone} ${pulse ? "pulse" : ""}`} aria-hidden="true" />;
}

/** Pulsing LIVE marker. */
export function LivePulse({ label = "Live", tone = "good" }: { label?: string; tone?: Tone }) {
  return <span className={`live-chip live-${tone}`}><span className="live-dot" />{label}</span>;
}
