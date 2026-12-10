"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { IconActivity, IconAlertTriangle, IconBell, IconCommand, IconExternalLink, IconGrid, IconServer, IconSettings, IconUsers, IconWifi, IconZap } from "./icons";
import { api } from "@/lib/api-client";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { statusMeta } from "./Badges";
import type { IncidentDto } from "@/lib/api-types";

type Server = { id: string; name: string; host: string };
type Incident = { id: string; checkName: string; status: string };

import { readThemePreference, setThemePreference } from "@/components/features/f12-theme/theme-store";

type PaletteItem = {
  group: string;
  label: string;
  href?: string;
  actionId?: string;
  sub?: string;
  Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
};

const staticTargets: PaletteItem[] = [
  { group: "Quick Actions", label: "Toggle Dark / Light Mode", actionId: "toggle-theme", Icon: IconZap },
  { group: "Quick Actions", label: "Open Public Status Page", href: "/status", Icon: IconExternalLink },
  { group: "Quick Actions", label: "Open TV Ops Dashboard", href: "/tv", Icon: IconGrid },
  { group: "Quick Actions", label: "Audit Logs & Security Trail", href: "/configuration?tab=audit", Icon: IconCommand },
  { group: "Quick Actions", label: "Schedule Maintenance Window", href: "/configuration?tab=maintenance", Icon: IconSettings },
  { group: "Navigate", label: "Overview Dashboard", href: "/", Icon: IconGrid },
  { group: "Navigate", label: "Servers & Infrastructure", href: "/servers", Icon: IconServer },
  { group: "Navigate", label: "Monitoring Agents", href: "/agents", Icon: IconWifi },
  { group: "Navigate", label: "Synthetic Websites", href: "/websites", Icon: IconExternalLink },
  { group: "Navigate", label: "Incidents & Outages", href: "/incidents", Icon: IconAlertTriangle },
  { group: "Navigate", label: "Notification Channels", href: "/notifications", Icon: IconBell },
  { group: "Navigate", label: "System Configuration", href: "/configuration", Icon: IconSettings },
  { group: "Navigate", label: "User Profile & Security", href: "/profile", Icon: IconUsers },
  { group: "Help", label: "Keyboard Shortcuts", href: "#sutra-shortcuts", Icon: IconCommand },
];


export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [servers, setServers] = useState<Server[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  function openPalette() {
    setQuery("");
    setActiveIndex(0);
    setOpen(true);
    setTimeout(() => inputRef.current?.focus(), 10);
    Promise.all([api.servers(), api.incidents()])
      .then(([sp, ip]) => {
        setServers(sp.map((s) => ({ id: s.id, name: s.name, host: s.hostLabel })));
        setIncidents(ip.slice(0, 200).map((i: IncidentDto) => ({ id: i.id, checkName: i.title, status: i.status })));
      })
      .catch(() => undefined);
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => {
          if (current) return false;
          openPalette();
          return true;
        });
      }
      if (event.key === "Escape") setOpen(false);
    }
    function onOpenEvent() {
      openPalette();
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("sutra:open-search", onOpenEvent);
    window.addEventListener("Sutra:open-search", onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("sutra:open-search", onOpenEvent);
      window.removeEventListener("Sutra:open-search", onOpenEvent);
    };
  }, []);

  const results = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const nav = staticTargets.filter((t) => !q || t.label.toLowerCase().includes(q));
    const serverResults: PaletteItem[] = servers.filter((s) => !q || `${s.name} ${s.host}`.toLowerCase().includes(q)).slice(0, 5)
      .map((s) => ({ group: "Servers", label: s.name, sub: s.host, href: `/servers/${s.id}`, Icon: IconServer }));
    const incidentResults: PaletteItem[] = incidents.filter((i) => !q || i.checkName.toLowerCase().includes(q)).slice(0, 5)
      .map((i) => ({ group: "Incidents", label: i.checkName, sub: statusMeta("incident", i.status).label, href: `/incidents/${i.id}`, Icon: IconAlertTriangle }));
    return [...nav, ...serverResults, ...incidentResults];
  }, [query, servers, incidents]);

  function go(item: PaletteItem) {
    setOpen(false);
    if (item.actionId === "toggle-theme") {
      const cur = readThemePreference();
      setThemePreference(cur === "dark" ? "light" : "dark");
      return;
    }
    if (item.href === "#sutra-shortcuts" || item.href === "#Sutra-shortcuts") {
      window.dispatchEvent(new CustomEvent("sutra:shortcuts"));
      window.dispatchEvent(new CustomEvent("Sutra:shortcuts"));
      return;
    }
    if (item.href) {
      router.push(item.href);
    }
  }

  if (!open) return null;

  const groups = Array.from(new Set(results.map((r) => r.group)));

  return (
    <Dialog open onOpenChange={setOpen}>
      <DialogContent variant="Sutra" overlayClassName="cmdk-overlay" className="cmdk" aria-label="Command palette" aria-describedby={undefined}
        onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); }}>
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <div className="cmdk-input-row">
          <IconActivity className="icon-svg" />
          <Input
            variant="bare"
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search servers, incidents, pages, actions…"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActiveIndex((i) => Math.min(i + 1, results.length - 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setActiveIndex((i) => Math.max(i - 1, 0)); }
              if (e.key === "Enter" && results[activeIndex]) go(results[activeIndex]);
            }}
          />
          <Kbd>ESC</Kbd>
        </div>
        <div className="cmdk-results" role="listbox" aria-label="Results">
          {results.length === 0 && <div className="cmdk-empty">No matches for &ldquo;{query}&rdquo;</div>}
          {groups.map((group) => (
            <div key={group}>
              <div className="cmdk-group-label">{group}</div>
              {results.filter((r) => r.group === group).map((r) => {
                const globalIndex = results.indexOf(r);
                return (
                  <div key={(r.href ?? r.actionId ?? "") + r.label} role="option" aria-selected={globalIndex === activeIndex} ref={globalIndex === activeIndex ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined} className={`cmdk-item ${globalIndex === activeIndex ? "active" : ""}`} onMouseEnter={() => setActiveIndex(globalIndex)} onClick={() => go(r)}>
                    <r.Icon className="icon-svg" />
                    <span>{r.label}</span>
                    {r.sub && <span className="path">{r.sub}</span>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="cmdk-foot" aria-hidden="true">
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> navigate</span>
          <span><Kbd>↵</Kbd> open</span>
          <span><Kbd>Esc</Kbd> close</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
