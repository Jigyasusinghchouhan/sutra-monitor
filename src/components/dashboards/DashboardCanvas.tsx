"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui";
import {
  GRID_COLUMNS, RANGE_KEYS, REFRESH_CHOICES, WIDGET_LABELS, moveWidget, resizeWidget,
  type DashboardDefinition, type RangeKey, type Widget,
} from "@/lib/dashboards";
import type { DashboardOptions, WidgetData } from "@/lib/dashboards-client";
import { WidgetBody } from "./WidgetBody";
import "./dashboards.css";

export type WidgetFetcher = (widget: Widget, values: Record<string, string>, range: RangeKey) => Promise<WidgetData>;

/** The values a variable can take, from the loaded options. */
function choicesFor(kind: "server" | "tag" | "check", o: DashboardOptions): Array<{ value: string; label: string }> {
  if (kind === "server") return o.servers.map((s) => ({ value: s.id, label: s.name }));
  if (kind === "tag") return o.tags.map((t) => ({ value: t, label: t }));
  return o.checks.map((c) => ({ value: c.id, label: c.name }));
}

function WidgetCard({ widget, values, range, tick, fetcher, links, edit }: {
  widget: Widget; values: Record<string, string>; range: RangeKey; tick: number; fetcher: WidgetFetcher; links: boolean;
  edit?: { index: number; count: number; onMove(d: -1 | 1): void; onSize(p: { w?: number; h?: number }): void; onEdit(): void; onRemove(): void };
}) {
  const [data, setData] = useState<WidgetData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const fetcherRef = useRef(fetcher);
  useEffect(() => { fetcherRef.current = fetcher; });
  const widgetKey = JSON.stringify(widget.config);
  const valuesKey = JSON.stringify(values);
  const isStatic = widget.config.type === "markdown";

  useEffect(() => {
    if (isStatic) return;
    let cancelled = false;
    setLoading(true);
    fetcherRef.current(widget, JSON.parse(valuesKey), range)
      .then((d) => { if (!cancelled) { setData(d); setError(null); } })
      .catch((e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // widget identity is captured by widgetKey; tick drives the auto-refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [widgetKey, valuesKey, range, tick, isStatic]);

  return (
    <div className="dash-cell" style={{ ["--w" as string]: widget.w, ["--h" as string]: widget.h }}>
      <div className="dash-cell-head">
        <h3 title={widget.title}>{widget.title || WIDGET_LABELS[widget.config.type]}</h3>
        {edit && (
          <div className="dash-edit-tools" role="group" aria-label={`Edit ${widget.title || "widget"}`}>
            <button type="button" onClick={() => edit.onMove(-1)} disabled={edit.index === 0} aria-label="Move up" title="Move earlier">↑</button>
            <button type="button" onClick={() => edit.onMove(1)} disabled={edit.index === edit.count - 1} aria-label="Move down" title="Move later">↓</button>
            <button type="button" onClick={() => edit.onSize({ w: widget.w - 1 })} disabled={widget.w <= 1} aria-label="Narrower" title="Narrower">W−</button>
            <button type="button" onClick={() => edit.onSize({ w: widget.w + 1 })} disabled={widget.w >= GRID_COLUMNS} aria-label="Wider" title="Wider">W+</button>
            <button type="button" onClick={() => edit.onSize({ h: widget.h - 1 })} disabled={widget.h <= 1} aria-label="Shorter" title="Shorter">H−</button>
            <button type="button" onClick={() => edit.onSize({ h: widget.h + 1 })} disabled={widget.h >= 4} aria-label="Taller" title="Taller">H+</button>
            <button type="button" onClick={edit.onEdit}>Edit</button>
            <button type="button" onClick={edit.onRemove} style={{ color: "var(--critical-text)" }}>Remove</button>
          </div>
        )}
      </div>
      <div className="dash-cell-body"><WidgetBody widget={widget} data={data} loading={loading} error={error} links={links} /></div>
    </div>
  );
}

export function DashboardCanvas({ definition, options, optionsLoading, fetcher, links = true, editing = false, onChange, onEditWidget }: {
  definition: DashboardDefinition; options: DashboardOptions | null; optionsLoading: boolean; fetcher: WidgetFetcher; links?: boolean;
  editing?: boolean; onChange?: (d: DashboardDefinition) => void; onEditWidget?: (id: string) => void;
}) {
  const [range, setRange] = useState<RangeKey>(definition.defaults.range);
  const [refreshSec, setRefreshSec] = useState<number>(definition.defaults.refreshSec);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [tick, setTick] = useState(0);

  // A variable's value is the user's pick if it is still valid, otherwise the first available choice.
  const values = useMemo(() => {
    const out: Record<string, string> = {};
    if (!options) return out;
    for (const v of definition.vars) {
      const choices = choicesFor(v.kind, options);
      out[v.name] = choices.some((c) => c.value === picked[v.name]) ? picked[v.name] : (choices[0]?.value ?? "");
    }
    return out;
  }, [definition.vars, options, picked]);

  useEffect(() => {
    if (!refreshSec || editing) return;
    const id = setInterval(() => { if (document.visibilityState === "visible") setTick((t) => t + 1); }, refreshSec * 1000);
    return () => clearInterval(id);
  }, [refreshSec, editing]);

  const update = useCallback((widgets: Widget[]) => onChange?.({ ...definition, widgets }), [definition, onChange]);
  const waitingForOptions = definition.vars.length > 0 && (optionsLoading || !options);

  return (
    <div>
      <div className="dash-toolbar">
        {definition.vars.map((v) => (
          <label key={v.name}>${v.name}
            <NativeSelect aria-label={`Variable ${v.name}`} value={values[v.name] ?? ""} disabled={!options}
              onChange={(e) => setPicked((p) => ({ ...p, [v.name]: e.target.value }))}>
              {options && choicesFor(v.kind, options).length === 0 && <NativeSelectOption value="">No {v.kind}s found</NativeSelectOption>}
              {options && choicesFor(v.kind, options).map((c) => <NativeSelectOption key={c.value} value={c.value}>{c.label}</NativeSelectOption>)}
            </NativeSelect>
          </label>
        ))}
        <label>Time range
          <NativeSelect aria-label="Time range" value={range} onChange={(e) => setRange(e.target.value as RangeKey)}>
            {RANGE_KEYS.map((r) => <NativeSelectOption key={r} value={r}>Last {r}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label>Refresh
          <NativeSelect aria-label="Auto-refresh" value={refreshSec} onChange={(e) => setRefreshSec(Number(e.target.value))}>
            {REFRESH_CHOICES.map((s) => <NativeSelectOption key={s} value={s}>{s === 0 ? "Off" : s < 60 ? `${s}s` : `${s / 60}m`}</NativeSelectOption>)}
          </NativeSelect>
        </label>
      </div>
      {waitingForOptions ? <Skeleton height={160} /> : (
        <div className="dash-grid">
          {definition.widgets.map((w, i) => (
            <WidgetCard key={w.id} widget={w} values={values} range={range} tick={tick} fetcher={fetcher} links={links}
              edit={editing ? {
                index: i, count: definition.widgets.length,
                onMove: (d) => update(moveWidget(definition.widgets, w.id, d)),
                onSize: (p) => update(resizeWidget(definition.widgets, w.id, p)),
                onEdit: () => onEditWidget?.(w.id),
                onRemove: () => update(definition.widgets.filter((x) => x.id !== w.id)),
              } : undefined} />
          ))}
        </div>
      )}
    </div>
  );
}
