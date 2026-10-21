"use client";

import Link from "next/link";
import { type ReactNode, useId } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { Tone } from "@/lib/status";
import { TONE_VAR } from "@/components/viz";

export type SummaryStripTone = Tone | "neutral";

export type SummaryStripItem = {
  id?: string;
  label: string;
  value: number | string;
  unit?: string;
  sub?: ReactNode;
  tone?: SummaryStripTone;
  trend?: number[];
  href?: string;
  onClick?: () => void;
  active?: boolean;
  title?: string;
};

export interface SummaryStripProps {
  items: SummaryStripItem[];
  className?: string;
}

function MiniTrend({ values, tone = "neutral" }: { values?: number[]; tone?: SummaryStripTone }) {
  const uid = useId().replace(/:/g, "");
  const color = tone === "neutral" ? "var(--text-faint)" : TONE_VAR[tone as Tone] ?? "var(--text-faint)";
  const isCritical = tone === "critical";

  if (!values || values.length === 0) {
    return <div className="summary-strip-trend" aria-hidden="true"><div style={{ height: 2, width: "100%", background: "var(--hairline)", borderRadius: 1 }} /></div>;
  }

  // If all values are 0, draw a clean subtle baseline
  const max = Math.max(...values, 0);
  const min = Math.min(...values, 0);

  // If there are many points, draw an SVG sparkline
  const W = 100;
  const H = 16;
  const pad = 2;
  const range = Math.max(max - min, 1);

  const pts = values.map((v, i) => {
    const x = values.length > 1 ? (i / (values.length - 1)) * W : W / 2;
    const y = H - pad - ((v - min) / range) * (H - pad * 2);
    return [x, y] as const;
  });

  const path = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const lastPt = pts[pts.length - 1];

  return (
    <div className="summary-strip-trend" aria-hidden="true" title="24-hour trend">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" style={{ display: "block", overflow: "visible" }}>
        <defs>
          <linearGradient id={`st${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={isCritical ? 0.45 : 0.25} />
            <stop offset="100%" stopColor={color} stopOpacity="0.0" />
          </linearGradient>
          {isCritical && (
            <filter id={`stGlow${uid}`} x="-20%" y="-20%" width="140%" height="140%">
              <feDropShadow dx="0" dy="1" stdDeviation="1.5" floodColor={color} floodOpacity="0.5" />
            </filter>
          )}
        </defs>
        <path d={`${path} L${W},${H} L0,${H} Z`} fill={`url(#st${uid})`} />
        <path d={path} fill="none" stroke={color} strokeWidth={isCritical ? 1.8 : 1.5} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" filter={isCritical ? `url(#stGlow${uid})` : undefined} />
        {isCritical && pts.length > 0 && (
          <>
            <circle cx={lastPt[0]} cy={lastPt[1]} r="3.5" fill={color} opacity="0.4" className="trend-pulse-ring" />
            <circle cx={lastPt[0]} cy={lastPt[1]} r="1.5" fill={color} stroke="var(--surface-1)" strokeWidth="0.5" />
          </>
        )}
      </svg>
    </div>
  );
}

export function SummaryStrip({ items, className = "" }: SummaryStripProps) {
  return (
    <section className={`summary-strip ${className}`} aria-label="Page summary numbers and 24h trends">
      {items.map((item, idx) => {
        const tone = item.tone ?? "neutral";
        const isCritical = tone === "critical";
        const isClickable = Boolean(item.href || item.onClick);
        const content = (
          <>
            <div className="summary-strip-head">
              {tone !== "neutral" && (
                <span
                  style={{
                    display: "inline-block",
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    background: TONE_VAR[tone as Tone] ?? "var(--unknown)",
                    flexShrink: 0,
                    marginRight: 2,
                  }}
                  className={isCritical ? "sdot pulse" : ""}
                  aria-hidden="true"
                />
              )}
              <span className={`summary-strip-value ${tone !== "neutral" ? `tone-${tone}` : ""}`}>
                {item.value}
              </span>
              <span className="summary-strip-label">{item.label}</span>
              {item.unit && <span className="unit" style={{ color: "var(--text-faint)", fontSize: 11 }}>{item.unit}</span>}
              {item.sub && <span className="summary-strip-sub">{item.sub}</span>}
            </div>
            <MiniTrend values={item.trend} tone={tone} />
          </>
        );

        const itemCls = [
          "summary-strip-item",
          isCritical ? "is-critical" : "",
          tone !== "neutral" ? `tone-${tone}` : "",
          isClickable ? "is-clickable" : "",
          item.active ? "is-active" : "",
        ]
          .filter(Boolean)
          .join(" ");

        if (item.href) {
          return (
            <Link
              key={item.id ?? `${item.label}-${idx}`}
              href={item.href}
              className={itemCls}
              title={item.title ?? `${item.value} ${item.label}`}
              aria-current={item.active ? "page" : undefined}
            >
              {content}
            </Link>
          );
        }

        if (item.onClick) {
          return (
            <button
              type="button"
              key={item.id ?? `${item.label}-${idx}`}
              onClick={item.onClick}
              className={itemCls}
              title={item.title ?? `${item.value} ${item.label}`}
              aria-pressed={item.active ? "true" : "false"}
            >
              {content}
            </button>
          );
        }

        return (
          <div
            key={item.id ?? `${item.label}-${idx}`}
            className={itemCls}
            title={item.title ?? `${item.value} ${item.label}`}
          >
            {content}
          </div>
        );
      })}
    </section>
  );
}

export function SummaryStripSkeleton({ count = 4, className = "" }: { count?: number; className?: string }) {
  return (
    <section className={`summary-strip ${className}`} aria-busy="true" aria-label="Loading summary">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="summary-strip-item">
          <div className="summary-strip-head" style={{ gap: 8 }}>
            <Skeleton style={{ height: 20, width: 32 }} />
            <Skeleton style={{ height: 14, width: 70 }} />
          </div>
          <div className="summary-strip-trend" style={{ marginTop: 6 }}>
            <Skeleton style={{ height: 14, width: "100%" }} />
          </div>
        </div>
      ))}
    </section>
  );
}
