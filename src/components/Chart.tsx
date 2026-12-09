"use client";

import { useId } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export function AreaChart({ data, color = "var(--accent)", unit = "%", height = 88 }: { data: number[]; color?: string; unit?: string; height?: number }) {
  const uid = useId().replace(/:/g, "");
  const gradientId = `fill-${uid}`;
  if (data.length < 2) return <div className="trend-empty" style={{ height }}>No data yet</div>;
  const width = 100;
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const range = Math.max(max - min, 1);
  const stepX = width / Math.max(data.length - 1, 1);

  const points = data.map((v, i) => {
    const x = i * stepX;
    const y = height - ((v - min) / range) * (height - 8) - 4;
    return [x, y] as const;
  });

  const linePath = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const areaPath = `${linePath} L${width},${height} L0,${height} Z`;
  const last = data[data.length - 1];
  const lastPt = points[points.length - 1];

  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="none" className="spark" role="img" aria-label={`Trend chart, latest value ${last}${unit}`}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.40" />
            <stop offset="50%" stopColor={color} stopOpacity="0.12" />
            <stop offset="100%" stopColor={color} stopOpacity="0.0" />
          </linearGradient>
          <filter id={`areaGlow${uid}`} x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="1" stdDeviation="2" floodColor={color} floodOpacity="0.45" />
          </filter>
        </defs>
        <line x1="0" y1={height * 0.3} x2={width} y2={height * 0.3} stroke="var(--hairline)" strokeWidth="0.5" strokeDasharray="3 3" />
        <line x1="0" y1={height * 0.7} x2={width} y2={height * 0.7} stroke="var(--hairline)" strokeWidth="0.5" strokeDasharray="3 3" />
        <line x1="0" y1={height - 4} x2={width} y2={height - 4} stroke="var(--border)" strokeWidth="0.5" />
        <path d={areaPath} fill={`url(#${gradientId})`} stroke="none" />
        <path d={linePath} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" filter={`url(#areaGlow${uid})`} />
        {points.length > 0 && (
          <>
            <circle cx={lastPt[0]} cy={lastPt[1]} r="5" fill={color} opacity="0.3" className="trend-pulse-ring" />
            <circle cx={lastPt[0]} cy={lastPt[1]} r="2.5" fill={color} stroke="var(--surface-1)" strokeWidth="0.8" />
          </>
        )}
      </svg>
    </div>
  );
}

export function RangeToggle({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: readonly string[] }) {
  return (
    <ToggleGroup type="single" variant="Sutra" className="range-toggle" aria-label="Range" value={value} onValueChange={(v) => { if (v) onChange(v); }}>
      {options.map((opt) => (
        <ToggleGroupItem key={opt} value={opt} className={opt === value ? "active" : undefined}>{opt}</ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
