"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  IconActivity, IconAlertTriangle, IconBell, IconFileText, IconChevronDown, IconChevronLeft, IconChevronRight, IconExternalLink, IconGrid, IconLogOut, IconServer, IconSettings, IconTerminal, IconUsers, IconWifi, IconX, IconZap,
} from "./icons";
import { api, sharedJson } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useLiveData } from "@/lib/useLiveData";

type NavLeaf = { href: string; label: string; Icon: (p: { className?: string }) => React.JSX.Element; badgeKey?: "servers" | "incidents" | "notifications" | "agents" };

const MOBILE_QUERY = "(max-width: 900px)";

const nav: NavLeaf[] = [
  { href: "/", label: "Dashboard", Icon: IconGrid },
  { href: "/servers", label: "Servers", Icon: IconServer, badgeKey: "servers" },
  { href: "/agents", label: "Agents", Icon: IconWifi, badgeKey: "agents" },
  { href: "/kubernetes", label: "Kubernetes", Icon: IconGrid },
  { href: "/websites", label: "Websites", Icon: IconExternalLink },
  { href: "/incidents", label: "Incidents", Icon: IconAlertTriangle, badgeKey: "incidents" },
  { href: "/logs", label: "Logs", Icon: IconTerminal },
  { href: "/metrics", label: "Metrics", Icon: IconActivity },
  { href: "/dashboards", label: "Dashboards", Icon: IconGrid },
  { href: "/reports", label: "Reports", Icon: IconFileText },
  { href: "/on-call", label: "On-call", Icon: IconUsers },
  { href: "/alert-rules", label: "Alert rules", Icon: IconZap },
  { href: "/notifications", label: "Notifications", Icon: IconBell, badgeKey: "notifications" },
  { href: "/configuration", label: "Configuration", Icon: IconSettings },
];

export default function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try { return localStorage.getItem("sidebar-collapsed") === "1"; } catch { return false; }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const summary = useLiveData(() => api.dashboardSummary(), "sidebar-summary").data;
  const [me, setMe] = useState<{ email: string; role: string } | null>(null);

  useEffect(() => {
    sharedJson("/auth/me", 30_000).then((r) => r.data as { admin?: { email: string; role: string } } | null).then((p) => { if (p?.admin) setMe(p.admin); }).catch(() => undefined);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    // The hamburger only opens the Sheet where the off-canvas menu exists (≤900px); on desktop it is a no-op as before.
    function onToggle() { if (window.matchMedia(MOBILE_QUERY).matches) setMobileOpen((v) => !v); }
    const mq = window.matchMedia(MOBILE_QUERY);
    function onViewport() { if (!mq.matches) setMobileOpen(false); }
    window.addEventListener("toggle-sidebar", onToggle);
    mq.addEventListener("change", onViewport);
    return () => { window.removeEventListener("toggle-sidebar", onToggle); mq.removeEventListener("change", onViewport); };
  }, []);

  function toggleCollapsed() {
    setCollapsed((current) => {
      const next = !current;
      try { localStorage.setItem("sidebar-collapsed", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  }

  function badgeFor(key?: NavLeaf["badgeKey"]): { n: number; alert: boolean } | undefined {
    if (!summary || !key) return undefined;
    if (key === "servers") return summary.servers.unhealthy > 0 ? { n: summary.servers.unhealthy, alert: true } : { n: summary.servers.total, alert: false };
    if (key === "agents") { const bad = summary.agents.stale + summary.agents.offline; return bad > 0 ? { n: bad, alert: true } : { n: summary.agents.total, alert: false }; }
    if (key === "incidents") return { n: summary.incidents.open, alert: summary.incidents.open > 0 };
    return summary.notifications.failedLast24h > 0 ? { n: summary.notifications.failedLast24h, alert: true } : undefined;
  }

  function isActive(href: string) {
    if (href === "/") return pathname === "/";
    if (href === "/incidents") return pathname === "/incidents" || pathname.startsWith("/incidents/");
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  /** Shared sidebar body: the desktop <aside> and the mobile shadcn <Sheet> render the same navigation. */
  function body(mobile: boolean) {
    const closeIfMobile = () => { if (mobile) setMobileOpen(false); };
    return (
      <>
        <div className="sidebar-header">
          <img src="/favicon.svg" alt="" className="sidebar-logo" />
          <img src="/logo.png" alt="Sutra" className="sidebar-title sidebar-wordmark" />
          {!mobile && <Button variant="unstyled" className="sidebar-collapse-btn" onClick={toggleCollapsed} aria-label="Collapse sidebar"><IconChevronLeft /></Button>}
          {/* Close (X) belongs only to the phone/tablet Sheet; on desktop the Button's own display utility beat the
              .mobile-close-btn { display: none } rule and showed a dead X next to the collapse chevron. */}
          {mobile && <SheetClose asChild><Button variant="icon" className="mobile-close-btn" aria-label="Close menu"><IconX /></Button></SheetClose>}
        </div>
        {!mobile && collapsed && <Button variant="icon" style={{ margin: "0 auto 10px" }} onClick={toggleCollapsed} aria-label="Expand sidebar"><IconChevronRight /></Button>}

        <Link href="/" className="workspace-switch" title="Go to Dashboard" onClick={closeIfMobile} style={{ textDecoration: "none", color: "inherit" }}>
          <span className="dot" />
          <strong>Sutra Production</strong>
          <IconChevronDown className="icon-svg chev" />
        </Link>

        <nav className="nav-scroll" aria-label="Main navigation" onClick={closeIfMobile}>
          <div className="nav-group" style={{ marginTop: 4 }}>
            {nav.map((item) => {
              const badge = badgeFor(item.badgeKey);
              const link = (
                <Link key={item.href} href={item.href} className={`nav-item ${isActive(item.href) ? "active" : ""}`} aria-label={!mobile && collapsed ? item.label : undefined} aria-current={isActive(item.href) ? "page" : undefined}>
                  <span className="nav-icon"><item.Icon /></span>
                  <span>{item.label}</span>
                  {badge && <Badge variant="plain" className={`nav-badge ${badge.alert ? "alert" : ""}`}>{badge.n}</Badge>}
                </Link>
              );
              return !mobile && collapsed ? (
                <Tooltip key={item.href}>
                  <TooltipTrigger asChild>{link}</TooltipTrigger>
                  <TooltipContent side="right">{item.label}</TooltipContent>
                </Tooltip>
              ) : link;
            })}
          </div>
        </nav>

        <div className="sidebar-footer" onClick={closeIfMobile}>
          <Link href="/profile" className={`nav-item ${isActive("/profile") ? "active" : ""}`} title="User Profile"><span className="nav-icon"><IconUsers /></span><span>User Profile</span></Link>
          <Button variant="unstyled" className="nav-item" style={{ width: "100%", marginBottom: 4 }} onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); router.push("/login"); }}>
            <span className="nav-icon"><IconLogOut /></span><span>Sign out</span>
          </Button>
          <div className="user-chip">
            <span className="avatar">{me ? me.email.slice(0, 2).toUpperCase() : "--"}</span>
            <span><strong>{me?.email ?? "Signed out"}</strong><small style={{ textTransform: "capitalize" }}>{me?.role ?? ""}</small></span>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <aside className={`sidebar ${collapsed ? "collapsed" : ""}`}>{body(false)}</aside>
      {/* Phones / tablets: the same navigation in a shadcn Sheet behind the topbar hamburger. */}
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent variant="Sutra" side="left" className="sidebar sidebar-sheet" overlayClassName="sidebar-sheet-overlay" aria-describedby={undefined}>
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          {body(true)}
        </SheetContent>
      </Sheet>
    </>
  );
}
