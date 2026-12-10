"use client";

import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { MAX_SERIES_PER_WIDGET, validateWidget, type DashboardVar, type NumberSource, type SeriesSpec, type Widget, type WidgetConfig } from "@/lib/dashboards";
import type { DashboardOptions } from "@/lib/dashboards-client";

type Props = { widget: Widget; vars: DashboardVar[]; options: DashboardOptions | null; onSave(w: Widget): void; onClose(): void };

function RefSelect({ value, kind, vars, options, onChange, label }: { value: string; kind: "server" | "check"; vars: DashboardVar[]; options: DashboardOptions | null; onChange(v: string): void; label: string }) {
  const list = kind === "server" ? (options?.servers ?? []).map((s) => ({ id: s.id, name: s.name })) : (options?.checks ?? []).map((c) => ({ id: c.id, name: c.name }));
  return (
    <label>{label}
      <NativeSelect value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {!value && <NativeSelectOption value="">Choose…</NativeSelectOption>}
        {vars.filter((v) => v.kind === kind).map((v) => <NativeSelectOption key={v.name} value={`$${v.name}`}>${v.name} (dropdown)</NativeSelectOption>)}
        {list.map((o) => <NativeSelectOption key={o.id} value={o.id}>{o.name}</NativeSelectOption>)}
      </NativeSelect>
    </label>
  );
}

function TagsInput({ value, onChange }: { value: Record<string, string>; onChange(v: Record<string, string>): void }) {
  const text = Object.entries(value).map(([k, v]) => `${k}:${v}`).join(",");
  const [raw, setRaw] = useState(text);
  return (
    <label>Tags (key:value, comma separated)
      <Input value={raw} onChange={(e) => {
        setRaw(e.target.value);
        const out: Record<string, string> = {};
        for (const part of e.target.value.split(",")) { const m = part.trim().match(/^([^:=]+)[:=](.*)$/); if (m) out[m[1].trim()] = m[2].trim(); }
        onChange(out);
      }} />
    </label>
  );
}

function SeriesEditor({ s, onChange, vars, options }: { s: SeriesSpec; onChange(s: SeriesSpec): void; vars: DashboardVar[]; options: DashboardOptions | null }) {
  const label = s.label ?? "";
  const setLabel = (v: string) => onChange({ ...s, label: v || undefined } as SeriesSpec);
  return (
    <div className="row">
      <label>Source
        <NativeSelect value={s.source} aria-label="Series source" onChange={(e) => {
          const src = e.target.value;
          onChange(src === "server" ? { source: "server", metric: "cpu", server: vars.find((v) => v.kind === "server") ? `$${vars.find((v) => v.kind === "server")!.name}` : "" }
            : src === "check_latency" ? { source: "check_latency", check: "" }
            : { source: "custom", name: options?.metricNames[0] ?? "", tags: {}, agg: "avg" });
        }}>
          <NativeSelectOption value="server">Server CPU / memory / disk</NativeSelectOption>
          <NativeSelectOption value="check_latency">Check response time</NativeSelectOption>
          <NativeSelectOption value="custom">Custom metric</NativeSelectOption>
        </NativeSelect>
      </label>
      {s.source === "server" && (<>
        <label>Metric
          <NativeSelect value={s.metric} aria-label="Metric" onChange={(e) => onChange({ ...s, metric: e.target.value as "cpu" | "mem" | "disk" })}>
            <NativeSelectOption value="cpu">CPU %</NativeSelectOption><NativeSelectOption value="mem">Memory %</NativeSelectOption><NativeSelectOption value="disk">Disk %</NativeSelectOption>
          </NativeSelect>
        </label>
        <RefSelect label="Server" kind="server" value={s.server} vars={vars} options={options} onChange={(v) => onChange({ ...s, server: v })} />
      </>)}
      {s.source === "check_latency" && <RefSelect label="Check" kind="check" value={s.check} vars={vars} options={options} onChange={(v) => onChange({ ...s, check: v })} />}
      {s.source === "custom" && (<>
        <label>Metric name
          <Input list="dash-metric-names" value={s.name} onChange={(e) => onChange({ ...s, name: e.target.value })} />
          <datalist id="dash-metric-names">{(options?.metricNames ?? []).map((n) => <option key={n} value={n} />)}</datalist>
        </label>
        <TagsInput value={s.tags} onChange={(tags) => onChange({ ...s, tags })} />
        <label>Aggregation
          <NativeSelect value={s.agg} aria-label="Aggregation" onChange={(e) => onChange({ ...s, agg: e.target.value as typeof s.agg })}>
            {["avg", "min", "max", "sum", "p95"].map((a) => <NativeSelectOption key={a} value={a}>{a}</NativeSelectOption>)}
          </NativeSelect>
        </label>
      </>)}
      <label>Legend label (optional)<Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} /></label>
    </div>
  );
}

function NumberSourceEditor({ v, onChange, vars, options }: { v: NumberSource; onChange(v: NumberSource): void; vars: DashboardVar[]; options: DashboardOptions | null }) {
  const firstServer = vars.find((x) => x.kind === "server");
  return (
    <div className="row">
      <label>Value
        <NativeSelect value={v.source} aria-label="Number source" onChange={(e) => {
          const src = e.target.value;
          onChange(src === "open_incidents" ? { source: "open_incidents" } : src === "failing_checks" ? { source: "failing_checks" }
            : src === "server" ? { source: "server", metric: "cpu", server: firstServer ? `$${firstServer.name}` : "", agg: "last" }
            : src === "check_latency" ? { source: "check_latency", check: "", agg: "last" }
            : { source: "custom", name: options?.metricNames[0] ?? "", tags: {}, agg: "avg" });
        }}>
          <NativeSelectOption value="open_incidents">Open incidents</NativeSelectOption>
          <NativeSelectOption value="failing_checks">Failing checks</NativeSelectOption>
          <NativeSelectOption value="server">Server CPU / memory / disk</NativeSelectOption>
          <NativeSelectOption value="check_latency">Check response time</NativeSelectOption>
          <NativeSelectOption value="custom">Custom metric</NativeSelectOption>
        </NativeSelect>
      </label>
      {v.source === "server" && (<>
        <label>Metric
          <NativeSelect value={v.metric} aria-label="Metric" onChange={(e) => onChange({ ...v, metric: e.target.value as "cpu" | "mem" | "disk" })}>
            <NativeSelectOption value="cpu">CPU %</NativeSelectOption><NativeSelectOption value="mem">Memory %</NativeSelectOption><NativeSelectOption value="disk">Disk %</NativeSelectOption>
          </NativeSelect>
        </label>
        <RefSelect label="Server" kind="server" value={v.server} vars={vars} options={options} onChange={(x) => onChange({ ...v, server: x })} />
      </>)}
      {v.source === "check_latency" && <RefSelect label="Check" kind="check" value={v.check} vars={vars} options={options} onChange={(x) => onChange({ ...v, check: x })} />}
      {(v.source === "server" || v.source === "check_latency") && (
        <label>Over range
          <NativeSelect value={v.agg} aria-label="Aggregation" onChange={(e) => onChange({ ...v, agg: e.target.value as "last" | "avg" | "max" })}>
            <NativeSelectOption value="last">Latest</NativeSelectOption><NativeSelectOption value="avg">Average</NativeSelectOption><NativeSelectOption value="max">Maximum</NativeSelectOption>
          </NativeSelect>
        </label>
      )}
      {v.source === "custom" && (<>
        <label>Metric name<Input list="dash-metric-names" value={v.name} onChange={(e) => onChange({ ...v, name: e.target.value })} /></label>
        <TagsInput value={v.tags} onChange={(tags) => onChange({ ...v, tags })} />
        <label>Aggregation
          <NativeSelect value={v.agg} aria-label="Aggregation" onChange={(e) => onChange({ ...v, agg: e.target.value as typeof v.agg })}>
            {["avg", "min", "max", "sum", "p95"].map((a) => <NativeSelectOption key={a} value={a}>{a}</NativeSelectOption>)}
          </NativeSelect>
        </label>
      </>)}
    </div>
  );
}

export function WidgetEditor({ widget, vars, options, onSave, onClose }: Props) {
  const [title, setTitle] = useState(widget.title);
  const [config, setConfig] = useState<WidgetConfig>(widget.config);
  const [error, setError] = useState<string | null>(null);

  function save() {
    const candidate = { ...widget, title, config };
    const r = validateWidget(candidate, vars);
    if (!r.ok) { setError(r.error); return; }
    onSave(r.value);
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
        <form className="modal" style={{ maxWidth: 680 }} onSubmit={(e) => { e.preventDefault(); save(); }}>
          <div className="modal-head"><DialogTitle variant="Sutra">Edit widget</DialogTitle></div>
          <div className="modal-body dash-form">
            <label>Title<Input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} /></label>

            {config.type === "timeseries" && (
              <fieldset>
                <legend>Series</legend>
                {config.series.map((s, i) => (
                  <div key={i}>
                    <SeriesEditor s={s} vars={vars} options={options} onChange={(ns) => setConfig({ ...config, series: config.series.map((x, j) => j === i ? ns : x) })} />
                    {config.series.length > 1 && <Button type="button" variant="ghost" size="sm" onClick={() => setConfig({ ...config, series: config.series.filter((_, j) => j !== i) })}>Remove series</Button>}
                  </div>
                ))}
                {config.series.length < MAX_SERIES_PER_WIDGET && (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setConfig({ ...config, series: [...config.series, { source: "server", metric: "cpu", server: vars.find((v) => v.kind === "server") ? `$${vars.find((v) => v.kind === "server")!.name}` : "" }] })}>Add series</Button>
                )}
              </fieldset>
            )}

            {config.type === "number" && (<>
              <NumberSourceEditor v={config.value} vars={vars} options={options} onChange={(value) => setConfig({ ...config, value })} />
              <div className="row">
                <label>Unit<Input value={config.unit} maxLength={8} onChange={(e) => setConfig({ ...config, unit: e.target.value })} /></label>
                <label>Decimals<Input type="number" min={0} max={4} value={config.decimals} onChange={(e) => setConfig({ ...config, decimals: Math.min(4, Math.max(0, Math.trunc(Number(e.target.value) || 0))) })} /></label>
              </div>
              <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" checked={config.thresholds !== null} onChange={(e) => setConfig({ ...config, thresholds: e.target.checked ? { warn: 80, crit: 90, direction: "above" } : null })} />
                Colour by thresholds
              </label>
              {config.thresholds && (
                <div className="row">
                  <label>Warning at<Input type="number" value={config.thresholds.warn} onChange={(e) => setConfig({ ...config, thresholds: { ...config.thresholds!, warn: Number(e.target.value) } })} /></label>
                  <label>Critical at<Input type="number" value={config.thresholds.crit} onChange={(e) => setConfig({ ...config, thresholds: { ...config.thresholds!, crit: Number(e.target.value) } })} /></label>
                  <label>Bad when value is
                    <NativeSelect value={config.thresholds.direction} aria-label="Threshold direction" onChange={(e) => setConfig({ ...config, thresholds: { ...config.thresholds!, direction: e.target.value as "above" | "below" } })}>
                      <NativeSelectOption value="above">at or above</NativeSelectOption><NativeSelectOption value="below">at or below</NativeSelectOption>
                    </NativeSelect>
                  </label>
                </div>
              )}
            </>)}

            {config.type === "statuslist" && (
              <div className="row">
                <label>List
                  <NativeSelect value={config.kind} aria-label="List kind" onChange={(e) => setConfig({ ...config, kind: e.target.value as "servers" | "checks" | "websites" })}>
                    <NativeSelectOption value="servers">Servers</NativeSelectOption><NativeSelectOption value="checks">All checks</NativeSelectOption><NativeSelectOption value="websites">Websites</NativeSelectOption>
                  </NativeSelect>
                </label>
                <label>Server tag
                  <NativeSelect value={config.tag} aria-label="Tag filter" onChange={(e) => setConfig({ ...config, tag: e.target.value })}>
                    <NativeSelectOption value="">Any</NativeSelectOption>
                    {vars.filter((v) => v.kind === "tag").map((v) => <NativeSelectOption key={v.name} value={`$${v.name}`}>${v.name} (dropdown)</NativeSelectOption>)}
                    {(options?.tags ?? []).map((t) => <NativeSelectOption key={t} value={t}>{t}</NativeSelectOption>)}
                  </NativeSelect>
                </label>
                <label>Max items<Input type="number" min={1} max={50} value={config.limit} onChange={(e) => setConfig({ ...config, limit: Math.min(50, Math.max(1, Math.trunc(Number(e.target.value) || 1))) })} /></label>
              </div>
            )}

            {config.type === "incidents" && (
              <div className="row">
                <label>Show
                  <NativeSelect value={config.status} aria-label="Incident filter" onChange={(e) => setConfig({ ...config, status: e.target.value as "open" | "all" })}>
                    <NativeSelectOption value="open">Open and acknowledged</NativeSelectOption><NativeSelectOption value="all">All (latest)</NativeSelectOption>
                  </NativeSelect>
                </label>
                <label>Max items<Input type="number" min={1} max={25} value={config.limit} onChange={(e) => setConfig({ ...config, limit: Math.min(25, Math.max(1, Math.trunc(Number(e.target.value) || 1))) })} /></label>
              </div>
            )}

            {config.type === "markdown" && (
              <label>Text (headings, **bold**, `code`, - lists, [links](https://…))
                <Textarea rows={8} maxLength={4000} value={config.text} onChange={(e) => setConfig({ ...config, text: e.target.value })} />
              </label>
            )}
            {error && <div role="alert" style={{ color: "var(--critical-text)", fontSize: "var(--fs-sm)" }}>{error}</div>}
          </div>
          <div className="modal-foot" style={{ display: "flex", justifyContent: "flex-end", gap: 8, padding: 12 }}>
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary">Apply</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
