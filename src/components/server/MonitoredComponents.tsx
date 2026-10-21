"use client";

import { useEffect, useMemo, useState } from "react";
import type { ServerConfigurationDto } from "@/lib/api-types";
import { StatusTag } from "@/components/Badges";
import { UptimeStrip } from "@/components/features/f05-uptime-strip/UptimeStrip";
import { ToggleSwitch } from "@/components/ToggleSwitch";
import { IconBox, IconChevronDown, IconChevronRight, IconSearch, IconTerminal, IconActivity } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";

type Comp = ServerConfigurationDto["components"][number];
type Group = { id: "docker" | "services" | "pm2"; title: string; hint: string; icon: typeof IconBox; match: (c: Comp) => boolean };
type Filter = "all" | "on" | "off" | "failed";

const GROUPS: Group[] = [
  { id: "docker", title: "Docker containers", hint: "Containers running on this server", icon: IconBox, match: (c) => c.kind === "container" },
  { id: "services", title: "Services", hint: "systemd services and timers (databases included)", icon: IconTerminal, match: (c) => c.kind === "service" || c.kind === "timer" },
  { id: "pm2", title: "PM2 processes", hint: "Node processes managed by PM2", icon: IconActivity, match: (c) => c.kind === "pm2" },
];
const PAGE = 50;
const keyOf = (c: Pick<Comp, "kind" | "owner" | "name">) => `${c.kind}:${c.owner ?? ""}:${c.name}`;
const OPEN_KEY = "srv-config-open-groups";

/** Monitored components as three drop-downs (Docker / Services / PM2): per-group "all ON/OFF", search, filters and a
 * switch per item, so turning things on or off is quick even with hundreds of services. */
export function MonitoredComponents({ components, busy, onToggle }: {
  components: Comp[] | null; busy: boolean;
  onToggle: (items: Comp[], monitor: boolean, label: string) => void;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<Record<string, Filter>>({});
  const [shown, setShown] = useState<Record<string, number>>({});

  useEffect(() => {
    try { const saved = window.localStorage.getItem(OPEN_KEY); if (saved) setOpen(JSON.parse(saved) as Record<string, boolean>); } catch { /* ignore */ }
  }, []);
  const persist = (next: Record<string, boolean>) => { setOpen(next); try { window.localStorage.setItem(OPEN_KEY, JSON.stringify(next)); } catch { /* ignore */ } };

  const grouped = useMemo(() => GROUPS.map((g) => ({ g, items: (components ?? []).filter(g.match).sort((a, b) => Number(b.status === "failed") - Number(a.status === "failed") || a.name.localeCompare(b.name)) })), [components]);

  if (components === null) return <Card><CardHeader><h2>Monitored components</h2></CardHeader><CardContent style={{ color: "var(--text-faint)" }}>Loading…</CardContent></Card>;

  return (
    <section className="card">
      <CardHeader>
        <h2>Monitored components</h2>
        <div style={{ display: "flex", gap: 6 }}>
          <Button variant="ghost" size="sm" onClick={() => persist(Object.fromEntries(GROUPS.map((g) => [g.id, true])))}>Expand all</Button>
          <Button variant="ghost" size="sm" onClick={() => persist(Object.fromEntries(GROUPS.map((g) => [g.id, false])))}>Collapse all</Button>
        </div>
      </CardHeader>
      <div className="acc-list">
        {grouped.map(({ g, items }) => {
          const monitored = items.filter((c) => c.monitored).length;
          const failed = items.filter((c) => c.status === "failed").length;
          const isOpen = open[g.id] ?? false;
          const q = (search[g.id] ?? "").trim().toLowerCase();
          const f = filter[g.id] ?? "all";
          const visible = items.filter((c) => (!q || `${c.name} ${c.owner ?? ""}`.toLowerCase().includes(q)) && (f === "all" || (f === "on" ? c.monitored : f === "off" ? !c.monitored : c.status === "failed")));
          const limit = shown[g.id] ?? PAGE;
          const Icon = g.icon;
          const allOn = items.length > 0 && monitored === items.length;
          return (
            <div className={`acc ${isOpen ? "acc-open" : ""}`} key={g.id}>
              <div className="acc-head">
                <Button variant="unstyled" type="button" className="acc-toggle" aria-expanded={isOpen} aria-controls={`acc-${g.id}`} onClick={() => persist({ ...open, [g.id]: !isOpen })}>
                  {isOpen ? <IconChevronDown className="icon-svg" /> : <IconChevronRight className="icon-svg" />}
                  <Icon className="icon-svg acc-icon" />
                  <span className="acc-title"><strong>{g.title}</strong><span className="cell-sub">{g.hint}</span></span>
                </Button>
                <div className="acc-meta">
                  {failed > 0 && <Badge variant="chip" className="chip-bad">{failed} failed</Badge>}
                  <span className="acc-count"><strong>{monitored}</strong> / {items.length} monitored</span>
                  <ToggleSwitch checked={allOn} showText={false} disabled={busy || items.length === 0} label={`${allOn ? "Stop monitoring" : "Monitor"} all ${g.title}`}
                    onChange={(next) => onToggle(items.filter((c) => c.monitored !== next), next, `${next ? "Now monitoring" : "Stopped monitoring"} all ${g.title.toLowerCase()} (${items.length}).`)} />
                </div>
              </div>
              {isOpen && (
                <div className="acc-body" id={`acc-${g.id}`}>
                  {items.length === 0 ? <p className="cell-sub" style={{ padding: "10px 16px" }}>Nothing reported yet — the agent adds {g.title.toLowerCase()} here as it discovers them.</p> : (
                    <>
                      <div className="acc-tools">
                        <div className="global-search" style={{ maxWidth: 260 }}>
                          <IconSearch className="icon-svg" />
                          <Input variant="bare" value={search[g.id] ?? ""} onChange={(e) => { setSearch({ ...search, [g.id]: e.target.value }); setShown({ ...shown, [g.id]: PAGE }); }} placeholder={`Search ${g.title.toLowerCase()}…`} aria-label={`Search ${g.title}`} />
                        </div>
                        <ToggleGroup type="single" variant="Sutra" className="seg" aria-label="Filter" value={f} onValueChange={(v) => { if (!v) return; setFilter({ ...filter, [g.id]: v as Filter }); setShown({ ...shown, [g.id]: PAGE }); }}>
                          {([["all", "All"], ["on", "ON"], ["off", "OFF"], ["failed", "Failed"]] as Array<[Filter, string]>).map(([v, label]) => (
                            <ToggleGroupItem key={v} value={v} className={f === v ? "seg-on" : undefined}>{label}</ToggleGroupItem>
                          ))}
                        </ToggleGroup>
                        <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                          <Button variant="secondary" size="sm" disabled={busy || visible.every((c) => c.monitored)} onClick={() => onToggle(visible.filter((c) => !c.monitored), true, `Now monitoring ${visible.filter((c) => !c.monitored).length} ${g.title.toLowerCase()}.`)}>Turn shown ON</Button>
                          <Button variant="secondary" size="sm" disabled={busy || visible.every((c) => !c.monitored)} onClick={() => onToggle(visible.filter((c) => c.monitored), false, `Stopped monitoring ${visible.filter((c) => c.monitored).length} ${g.title.toLowerCase()}.`)}>Turn shown OFF</Button>
                        </div>
                      </div>
                      <div className="acc-rows">
                        {visible.slice(0, limit).map((c) => (
                          <div className="acc-row" key={keyOf(c)}>
                            <span className="acc-name">
                              <strong className="mono">{c.name}</strong>
                              <span className="cell-sub">{c.kind === "pm2" ? `user ${c.owner}` : c.kind === "timer" ? "timer" : c.category === "database" ? "database" : ""}</span>
                              {c.checkId && <UptimeStrip checkId={c.checkId} label={c.name} />}
                            </span>
                            <StatusTag kind="component" value={c.status} />
                            <ToggleSwitch checked={c.monitored} disabled={busy} label={`Monitor ${c.name}`} onChange={(next) => onToggle([c], next, `${next ? "Monitoring" : "Stopped monitoring"} ${c.name}.`)} />
                          </div>
                        ))}
                        {visible.length === 0 && <p className="cell-sub" style={{ padding: "12px 16px" }}>No {g.title.toLowerCase()} match this filter.</p>}
                        {visible.length > limit && <Button variant="ghost" size="sm" style={{ margin: "8px 16px" }} onClick={() => setShown({ ...shown, [g.id]: limit + PAGE })}>Show {Math.min(PAGE, visible.length - limit)} more ({visible.length - limit} hidden)</Button>}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
