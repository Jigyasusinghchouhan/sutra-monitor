"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api-client";
import { StatusTag } from "@/components/Badges";
import { IconRefreshCw, IconSearch, IconTerminal } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { buildPickerTargets, filterPickerTargets, wrapIndex, type PickerMode, type PickerTarget } from "./helpers";

/**
 * Command-palette style, searchable picker of the server's containers, services/timers and PM2 processes
 * (same .cmdk look as the global Ctrl/⌘K palette). Mounted = open.
 */
export function ComponentPicker({ mode, serverId, serverName, pendingKey, error, onPick, onClose }: {
  mode: PickerMode;
  serverId: string;
  serverName: string;
  /** Key of the target whose restart request is in flight (disables the list). */
  pendingKey: string | null;
  /** Failure of the last pick (e.g. the commands endpoint refused), shown inline above the list. */
  error: string | null;
  onPick: (target: PickerTarget) => void;
  onClose: () => void;
}) {
  const [targets, setTargets] = useState<PickerTarget[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const baseId = useId();
  const listboxId = `${baseId}-list`;
  const optionId = (i: number) => `${baseId}-opt-${i}`;

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.docker(serverId), api.services(serverId)])
      .then(([d, s]) => { if (!cancelled) { setTargets(buildPickerTargets(d.containers, s.services)); setLoadError(null); } })
      .catch((e) => { if (!cancelled) setLoadError(e instanceof Error ? e.message : "Could not load this server's components."); });
    return () => { cancelled = true; };
  }, [serverId, attempt]);

  const results = useMemo(() => filterPickerTargets(targets ?? [], mode, query), [targets, mode, query]);
  const active = results.length === 0 ? -1 : Math.max(0, Math.min(activeIndex, results.length - 1));

  useEffect(() => {
    if (active >= 0) document.getElementById(`${baseId}-opt-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, baseId]);

  const busy = pendingKey !== null;
  function pick(t: PickerTarget | undefined) {
    if (!t || busy) return;
    onPick(t);
  }

  const groups = Array.from(new Set(results.map((r) => r.group)));
  const title = mode === "restart" ? "Restart a component" : "View logs";
  const placeholder = mode === "restart" ? "Search services, containers, PM2 processes to restart…" : "Search services, containers, PM2 processes…";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent variant="Sutra" overlayClassName="cmdk-overlay" className="cmdk f07-picker" aria-describedby={undefined}
        onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); }}>
        <div className="f07-picker-head">
          <DialogTitle variant="Sutra" className="f07-picker-title">{title}</DialogTitle>
          <span className="f07-picker-server">{serverName}</span>
        </div>
        <div className="cmdk-input-row">
          <IconSearch className="icon-svg" />
          <Input
            variant="bare"
            ref={inputRef}
            value={query}
            role="combobox"
            aria-label={title}
            aria-expanded="true"
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 ? optionId(active) : undefined}
            onChange={(e) => { setQuery(e.target.value); setActiveIndex(0); }}
            placeholder={placeholder}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActiveIndex(wrapIndex(active, 1, results.length)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setActiveIndex(wrapIndex(active, -1, results.length)); }
              if (e.key === "Enter") { e.preventDefault(); pick(results[active]); }
            }}
          />
          <Kbd>ESC</Kbd>
        </div>
        {error && <div className="banner banner-critical f07-picker-banner" role="alert">{error}</div>}
        <div className="cmdk-results" id={listboxId} role="listbox" aria-label={title} aria-busy={targets === null && !loadError}>
          {loadError ? (
            <div className="cmdk-empty" role="alert">
              {loadError}
              <div style={{ marginTop: 10 }}><Button variant="secondary" size="sm" onClick={() => { setLoadError(null); setAttempt((n) => n + 1); }}>Retry</Button></div>
            </div>
          ) : targets === null ? (
            <div className="cmdk-empty">Loading components&hellip;</div>
          ) : results.length === 0 ? (
            <div className="cmdk-empty">
              {query.trim() ? <>No matches for &ldquo;{query}&rdquo;</> : mode === "restart" ? "No restartable components reported by this server's agent." : "No components reported by this server's agent."}
            </div>
          ) : groups.map((group) => (
            <div key={group} role="group" aria-label={group}>
              <div className="cmdk-group-label" aria-hidden="true">{group}</div>
              {results.map((r, i) => {
                if (r.group !== group) return null;
                const pending = pendingKey === r.key;
                return (
                  <div
                    key={r.key}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    aria-disabled={busy || undefined}
                    className={`cmdk-item f07-option${i === active ? " active" : ""}${busy ? " is-busy" : ""}`}
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => pick(r)}
                  >
                    {mode === "restart" ? <IconRefreshCw className="icon-svg" /> : <IconTerminal className="icon-svg" />}
                    <span className="f07-option-main">
                      <span className="mono f07-option-label">{r.label}</span>
                      {r.sub && <span className="f07-option-sub">{r.sub}</span>}
                    </span>
                    <StatusTag kind="component" value={r.status} />
                    <span className="path">{pending ? "Requesting…" : mode === "restart" ? "Restart" : "Logs"}</span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="f07-picker-foot">
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
          <span><Kbd>↵</Kbd> {mode === "restart" ? "restart (asks to confirm)" : "open logs"}</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
