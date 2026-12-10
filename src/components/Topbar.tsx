"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { IconBell, IconMenu, IconSearch } from "./icons";
import { api, sharedJson } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { useLiveData } from "@/lib/useLiveData";
import { ThemeToggle } from "@/components/features/f12-theme/ThemeToggle";
import { TvViewLink } from "@/components/features/f08-tv/TvViewLink";
import { DensityToggle } from "@/components/DensityToggle";

const labelMap: Record<string, string> = {
  servers: "Servers", checks: "Checks", incidents: "Incidents", agents: "Agents", notifications: "Notifications",
  configuration: "Configuration", profile: "User Profile", aws: "AWS CloudWatch",
};

function segmentLabel(segment: string) {
  if (labelMap[segment]) return labelMap[segment];
  if (/^[0-9a-f-]{6,}$/i.test(segment)) return "Details";
  return segment.charAt(0).toUpperCase() + segment.slice(1);
}

const noopSubscribe = () => () => undefined;
function useIsMac() {
  return useSyncExternalStore(noopSubscribe, () => /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent), () => false);
}

type ConnectionState = "connected" | "degraded" | "disconnected";

export function Topbar() {
  const pathname = usePathname();
  const isMac = useIsMac();
  const searchHint = isMac ? "\u2318K" : "Ctrl K";
  const segments = pathname.split("/").filter(Boolean);
  const [connection, setConnection] = useState<ConnectionState>("connected");
  const [pipeline, setPipeline] = useState<{ overall: "ok" | "degraded" | "stopped"; reasons: string[]; environment?: string } | null>(null);

  useEffect(() => {
    const refresh = () => {
      sharedJson("/pipeline", 10_000).then((r) => (r.ok ? r.data : null)).then((p: { overall: "ok" | "degraded" | "stopped"; reasons: string[]; environment?: string } | null) => { if (p) setPipeline(p); }).catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 30000);
    return () => window.clearInterval(timer);
  }, []);

  const openCount = useLiveData(() => api.dashboardSummary(), "topbar-summary").data?.incidents.open ?? 0;

  useEffect(() => {
    const refresh = () => {
      sharedJson("/ready", 10_000).then((r) => r.data ?? {}).then((payload: { ready?: boolean; checks?: { database?: boolean; worker?: boolean } }) => {
        if (!payload.checks?.database) setConnection("disconnected");
        else if (!payload.ready) setConnection("degraded");
        else setConnection("connected");
      }).catch(() => setConnection("disconnected"));
    };
    refresh();
    const timer = window.setInterval(refresh, 30000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <>
      {pipeline?.overall === "stopped" && (
        <div role="alert" style={{ background: "var(--critical, #c23b3b)", color: "#fff", padding: "8px 16px", fontSize: 13, fontWeight: 600 }}>
          MONITORING STOPPED — {pipeline.reasons[0] ?? "the monitoring pipeline is not running."} Do not assume things are healthy.
        </div>
      )}
      <header className="topbar">
        <Button variant="icon" className="mobile-menu-btn" aria-label="Open menu" onClick={() => window.dispatchEvent(new Event("toggle-sidebar"))}><IconMenu /></Button>
        <nav className="breadcrumbs" aria-label="Breadcrumb">
          <Link href="/">Sutra</Link>
          {segments.map((seg, i) => {
            const href = "/" + segments.slice(0, i + 1).join("/");
            const isLast = i === segments.length - 1;
            return (
              <span key={href} style={{ display: "contents" }}>
                <span className="sep">/</span>
                {isLast ? <span className="current">{segmentLabel(seg)}</span> : <Link href={href}>{segmentLabel(seg)}</Link>}
              </span>
            );
          })}
          {segments.length === 0 && <span className="current">Dashboard</span>}
          <span className="env-chip"><span className="dot" />{pipeline?.environment ?? "…"}</span>
        </nav>

        <Button variant="unstyled" className="global-search" onClick={() => { window.dispatchEvent(new CustomEvent("sutra:open-search")); window.dispatchEvent(new CustomEvent("Sutra:open-search")); }} aria-label={`Open search (${searchHint})`} aria-keyshortcuts="Control+K Meta+K">
          <IconSearch className="icon-svg" />
          <span style={{ color: "var(--text-faint)", fontSize: 13 }}>Search servers, incidents, pages…</span>
          <Kbd className="kbd-hint">{searchHint}</Kbd>
        </Button>

        <div className="topbar-right">
          <Button variant="icon" className="mobile-search-btn" onClick={() => { window.dispatchEvent(new CustomEvent("sutra:open-search")); window.dispatchEvent(new CustomEvent("Sutra:open-search")); }} aria-label={`Open search (${searchHint})`}>
            <IconSearch />
          </Button>
          <span className="live-pill" title={connection === "degraded" ? "Database is up but the worker hasn't reported a recent cycle." : connection === "disconnected" ? "Database is unreachable." : "Database and worker are healthy."}>
            <span className="dot" style={{ background: connection === "connected" ? "var(--good)" : connection === "degraded" ? "var(--warning)" : "var(--critical)" }} />
            {connection === "connected" ? "Connected" : connection === "degraded" ? "Degraded" : "Disconnected"}
          </span>
          {pipeline?.overall === "degraded" && (
            <Link href="/configuration?tab=checks" className="live-pill" title={pipeline.reasons.join(" ")}>
              <span className="dot" style={{ background: "var(--warning)" }} />Monitoring degraded
            </Link>
          )}
          <TvViewLink />
          <DensityToggle />
          <ThemeToggle />
          <Button asChild variant="icon">
            <Link href="/incidents" aria-label={openCount > 0 ? `${openCount} open incidents` : "Incidents"}>
              <IconBell />
              {openCount > 0 && <span className="dot-badge" />}
            </Link>
          </Button>
        </div>
      </header>
    </>
  );
}
