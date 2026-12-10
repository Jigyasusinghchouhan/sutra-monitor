"use client";

import { FormEvent, MouseEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { StatusBadge, EmptyState } from "@/components/ui";
import { IconExternalLink, IconPlus, IconSearch, IconX } from "@/components/icons";
import { AreaChart } from "@/components/Chart";
import { useAutoRefresh } from "@/lib/useAutoRefresh";
import { RefreshControls } from "@/components/RefreshControls";
import { usePagination } from "@/lib/usePagination";
import { Pagination } from "@/components/Pagination";
import { WebsiteAdvancedFields } from "@/components/WebsiteAdvancedFields";
import { DEFAULT_WEBSITE_OPTIONS, WebsiteOptions, buildWebsiteConfig, websiteOptionsFromConfig } from "@/lib/website-config";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { TabBar } from "@/components/TabBar";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DownFor, refreshWebsiteDownSince, useWebsiteDownSince } from "@/components/features/f03-downfor";
import { SummaryStrip, SummaryStripSkeleton, type SummaryStripItem } from "@/components/SummaryStrip";
import { StreakDuration } from "@/components/websites/StreakDuration";
import { SslExpiryBadge } from "@/components/websites/SslExpiryBadge";
import { UptimeKumaHeartbeats } from "@/components/websites/UptimeKumaHeartbeats";
import type { SslCertificateInfo, WebsiteStreakInfo } from "@/lib/website-streaks";

type Check = {
  id: string; name: string; checkType: string; config: Record<string, unknown>; enabled: boolean;
  latestStatus?: "ok" | "fail" | "unknown"; lastObservedAt?: string; latencyMs?: number | null;
  latestDetail?: Record<string, unknown>; isPublic?: boolean;
};
type UptimeCheck = { id: string; uptimePct: number | null; history: (number | null)[] };

const STATUS_FILTERS = ["All", "Up", "Down"] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

export default function WebsitesSection() {
  const [checks, setChecks] = useState<Check[]>([]);
  const [uptimeById, setUptimeById] = useState<Map<string, UptimeCheck>>(new Map());
  const [streaks, setStreaks] = useState<Record<string, WebsiteStreakInfo>>({});
  const [sslInfo, setSslInfo] = useState<Record<string, SslCertificateInfo>>({});
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("All");
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [websiteOptions, setWebsiteOptions] = useState<WebsiteOptions>(DEFAULT_WEBSITE_OPTIONS);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [formError, setFormError] = useState("");
  const [editTarget, setEditTarget] = useState<Check | null>(null);
  const [editName, setEditName] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const [editIsPublic, setEditIsPublic] = useState(false);
  const [editWebsiteOptions, setEditWebsiteOptions] = useState<WebsiteOptions>(DEFAULT_WEBSITE_OPTIONS);
  const [editShowAdvanced, setEditShowAdvanced] = useState(false);
  const [editError, setEditError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Check | null>(null);

  const fetchData = useCallback(async () => {
    const [cr, ur, sr] = await Promise.all([
      fetch("/api/checks"),
      fetch("/api/uptime"),
      fetch("/api/websites/streaks").catch(() => null),
    ]);
    if (!cr.ok) throw new Error("Unable to load websites.");
    const cp = await cr.json() as { checks?: Check[] };
    setChecks((cp.checks ?? []).filter((c) => c.checkType === "website" || c.checkType === "ssl"));
    if (ur.ok) {
      const up = await ur.json() as { checks?: UptimeCheck[] };
      setUptimeById(new Map((up.checks ?? []).map((c) => [c.id, c])));
    }
    if (sr && sr.ok) {
      const sp = await sr.json() as { success?: boolean; data?: { streaks: Record<string, WebsiteStreakInfo>; ssl: Record<string, SslCertificateInfo> } };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the API wraps the payload as {data} or returns it bare
      const d = sp.data ?? (sp as any);
      if (d.streaks) setStreaks(d.streaks);
      if (d.ssl) setSslInfo(d.ssl);
    }
  }, []);

  const refreshState = useAutoRefresh(fetchData);

  // F03: one shared GET /api/websites/down-since for every card; refetch (throttled) when a card turns Down first.
  const downSince = useWebsiteDownSince();
  const downSinceMissing = downSince !== null && checks.some((c) => c.latestStatus === "fail" && !downSince[c.id]);
  useEffect(() => { if (downSinceMissing) refreshWebsiteDownSince(); }, [downSinceMissing]);

  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("status");
      if (q) {
        const lower = q.toLowerCase();
        if (lower === "down" || lower === "fail" || lower === "failing") {
          setStatusFilter("Down");
        } else if (lower === "up" || lower === "ok") {
          setStatusFilter("Up");
        } else if (lower === "all") {
          setStatusFilter("All");
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const selectStatusFilter = (next: StatusFilter) => {
    setStatusFilter(next);
    setPage(1);
    try {
      const url = new URL(window.location.href);
      if (next === "All") {
        url.searchParams.delete("status");
      } else {
        url.searchParams.set("status", next);
      }
      window.history.replaceState({}, "", url.toString());
    } catch {
      // ignore
    }
  };

  async function addWebsite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    const built = buildWebsiteConfig(url, websiteOptions);
    if (built.error) { setFormError(built.error); return; }
    const response = await fetch("/api/checks", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, checkType: "website", serverId: null, config: built.config, isPublic }),
    });
    if (!response.ok) { const body = await response.json().catch(() => null); setFormError(body?.error ?? "Could not create website check."); return; }
    const payload = await response.json() as { check: Check };
    setChecks((current) => [payload.check, ...current]);
    setName(""); setUrl(""); setIsPublic(false); setWebsiteOptions(DEFAULT_WEBSITE_OPTIONS); setShowAdvanced(false); setShowForm(false);
  }

  function openEdit(check: Check) {
    setEditError("");
    setEditTarget(check);
    setEditName(check.name);
    setEditUrl(String(check.config.url ?? ""));
    setEditIsPublic(Boolean(check.isPublic));
    setEditWebsiteOptions(websiteOptionsFromConfig(check.config));
    setEditShowAdvanced(false);
  }

  async function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editTarget) return;
    setEditError("");
    const built = buildWebsiteConfig(editUrl, editWebsiteOptions);
    if (built.error) { setEditError(built.error); return; }
    const response = await fetch(`/api/checks/${editTarget.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: editName, config: built.config, isPublic: editIsPublic }),
    });
    if (!response.ok) { const body = await response.json().catch(() => null); setEditError(body?.error ?? "Could not update website check."); return; }
    const payload = await response.json() as { check: Check };
    setChecks((current) => current.map((c) => (c.id === payload.check.id ? { ...c, ...payload.check } : c)));
    setEditTarget(null);
  }

  function removeCheck(check: Check, event: MouseEvent) {
    event.preventDefault(); event.stopPropagation();
    setDeleteTarget(check);
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const response = await fetch(`/api/checks/${deleteTarget.id}`, { method: "DELETE" });
    if (response.ok) setChecks((current) => current.filter((c) => c.id !== deleteTarget.id));
  }

  const filtered = useMemo(() => checks.filter((c) => {
    const matchesSearch = !search || `${c.name} ${String(c.config.url ?? "")}`.toLowerCase().includes(search.toLowerCase());
    const matchesStatus = statusFilter === "All" || (statusFilter === "Up" ? c.latestStatus === "ok" : c.latestStatus === "fail");
    return matchesSearch && matchesStatus;
  }), [checks, search, statusFilter]);

  const upCount = checks.filter((c) => c.latestStatus === "ok").length;
  const downCount = checks.filter((c) => c.latestStatus === "fail").length;
  const latencies = checks.map((c) => c.latencyMs).filter((v): v is number => typeof v === "number");
  const avgLatency = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;

  const allSsl = Object.values(sslInfo);
  const expiredSsl = allSsl.filter((s) => s.expired || (s.daysRemaining !== null && s.daysRemaining <= 0)).length;
  const expiringSsl = allSsl.filter((s) => !s.expired && s.daysRemaining !== null && s.daysRemaining <= 14).length;
  const minDaysRemaining = allSsl.reduce<number | null>((min, s) => {
    if (s.daysRemaining === null || s.expired) return min;
    return min === null ? s.daysRemaining : Math.min(min, s.daysRemaining);
  }, null);

  const sslTone: "good" | "warning" | "critical" | "neutral" =
    expiredSsl > 0 ? "critical" : expiringSsl > 0 ? "warning" : allSsl.length > 0 ? "good" : "neutral";
  const sslValue =
    expiredSsl > 0
      ? `${expiredSsl} expired`
      : expiringSsl > 0
        ? `${expiringSsl} expiring`
        : allSsl.length > 0
          ? "All valid"
          : "—";
  const sslSub = minDaysRemaining !== null ? `Closest: ${minDaysRemaining}d remaining` : "SSL certificates";

  const { page, setPage, pageSize, setPageSize, pageCount, pageItems, totalItems } = usePagination(filtered);

  return (
    <div>
      <div className="page-head" style={{ marginBottom: 14 }}>
        <div><h2 style={{ fontSize: 15, margin: 0 }}>Websites &amp; SSL checks</h2><p>HTTP(S) uptime monitoring — method, headers, auth, keyword and JSON assertions.</p></div>
        <div className="page-actions">
          <RefreshControls {...refreshState} />
          <Button variant="primary" onClick={() => setShowForm(true)}><IconPlus className="icon-svg" style={{ height: 13, width: 13 }} />Add website</Button>
        </div>
      </div>

      <SummaryStrip
        items={[
          {
            id: "all",
            label: "websites",
            value: checks.length,
            tone: "neutral",
            sub: `${checks.filter((c) => c.enabled).length} active`,
            onClick: () => selectStatusFilter("All"),
            active: statusFilter === "All",
            title: "Show all websites",
          },
          {
            id: "up",
            label: "up",
            value: upCount,
            tone: "good",
            sub: `${Math.round((upCount / (checks.length || 1)) * 100)}% uptime`,
            onClick: () => selectStatusFilter("Up"),
            active: statusFilter === "Up",
            title: "Filter by websites that are up",
          },
          {
            id: "down",
            label: "down",
            value: downCount,
            tone: downCount ? "critical" : "good",
            sub: downCount ? "offline alert" : "all healthy",
            onClick: () => selectStatusFilter("Down"),
            active: statusFilter === "Down",
            title: "Filter by websites that are down",
          },
          {
            id: "avg-latency",
            label: "avg latency",
            value: avgLatency != null ? `${avgLatency}ms` : "—",
            tone: "neutral",
            sub: "HTTP response",
            title: "Average HTTP response latency across monitored websites",
          },
          {
            id: "ssl-status",
            label: "ssl certs",
            value: sslValue,
            tone: sslTone,
            sub: sslSub,
            title: "SSL Certificate validity across monitored domains",
          },
        ]}
      />

      <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        <div className="global-search" style={{ maxWidth: 280 }}>
          <IconSearch className="icon-svg" />
          <Input variant="bare" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search websites" />
        </div>
        <TabBar label="Status" style={{ marginBottom: 0 }} active={statusFilter} onChange={(s) => selectStatusFilter(s as StatusFilter)} tabs={STATUS_FILTERS.map((s) => ({ id: s, label: s }))} />
      </div>

      {filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<IconExternalLink className="icon-svg" />}
            title={checks.length === 0 ? "No websites monitored yet" : "Nothing here"}
            body={checks.length === 0 ? "Add a URL to start checking it for uptime, response time, and content." : "No websites match this view."}
            action={checks.length === 0 ? <Button variant="primary" size="sm" onClick={() => setShowForm(true)}>Add website</Button> : undefined}
          />
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {pageItems.map((check) => {
            const uptime = uptimeById.get(check.id);
            const statusCode = check.latestDetail?.statusCode;
            const isSslCheck = check.checkType === "ssl";
            const checkUrl = check.config.url ? String(check.config.url) : isSslCheck && check.config.hostname ? `https://${check.config.hostname}` : "";
            const displayUrl = check.config.url ? String(check.config.url) : isSslCheck && check.config.hostname ? String(check.config.hostname) : "";
            const checkStreak = streaks[check.id];
            const checkSsl = sslInfo[check.id] ?? (check.latestDetail?.ssl as SslCertificateInfo | undefined) ?? (isSslCheck ? (check.latestDetail as unknown as SslCertificateInfo) : null);
            const isUp = check.latestStatus === "ok";
            const isDown = check.latestStatus === "fail";

            return (
              <div key={check.id} className="uk-monitor-card">
                <div className="uk-monitor-info">
                  <div className="uk-monitor-head-row">
                    <span className={`uk-pulse-dot ${isUp ? "is-up" : isDown ? "is-down" : "is-unknown"}`} />
                    <span className="uk-monitor-name" title={check.name}>{check.name}</span>

                    <div className="uk-badges-row">
                      <StreakDuration
                        status={check.latestStatus ?? "unknown"}
                        since={checkStreak?.since ?? (isDown ? downSince?.[check.id] : check.lastObservedAt)}
                      />

                      <SslExpiryBadge ssl={checkSsl} />

                      {statusCode != null && (
                        <span className={`uk-http-badge ${Number(statusCode) >= 200 && Number(statusCode) < 300 ? "status-2xx" : Number(statusCode) >= 300 && Number(statusCode) < 400 ? "status-3xx" : "status-err"}`}>
                          HTTP {String(statusCode)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="uk-url-row">
                    {checkUrl ? (
                      <a href={checkUrl} target="_blank" rel="noopener noreferrer" className="uk-url-link" title={checkUrl}>
                        <span>{displayUrl}</span>
                        <IconExternalLink style={{ height: 11, width: 11, marginLeft: 4, flexShrink: 0, opacity: 0.7 }} />
                      </a>
                    ) : (
                      <span className="mono" style={{ color: "var(--text-faint)", fontSize: 11 }}>—</span>
                    )}
                    {isSslCheck && <Badge variant="chip" style={{ fontSize: 10, padding: "1px 5px" }}>SSL Check</Badge>}
                    {!check.enabled && <Badge variant="chip" style={{ fontSize: 10, padding: "1px 5px" }}>Disabled</Badge>}
                  </div>
                </div>

                <div className="uk-heartbeat-container">
                  <UptimeKumaHeartbeats history={uptime?.history ?? []} />
                </div>

                <div className="uk-monitor-stats">
                  <div className="uk-stat-block">
                    <div className="uk-stat-val">{uptime?.uptimePct != null ? `${uptime.uptimePct.toFixed(2)}%` : "—"}</div>
                    <div className="uk-stat-lbl">30d uptime</div>
                  </div>
                  <div className="uk-stat-block">
                    <div className="uk-stat-val">{check.latencyMs != null ? `${check.latencyMs}ms` : "—"}</div>
                    <div className="uk-stat-lbl">response</div>
                  </div>
                  <div className="uk-monitor-actions">
                    <Button asChild variant="secondary" size="sm"><Link href={`/checks/${check.id}`}>History</Link></Button>
                    <Button variant="secondary" size="sm" onClick={() => openEdit(check)}>Edit</Button>
                    <Button variant="danger" size="sm" onClick={(e) => removeCheck(check, e)}>Remove</Button>
                  </div>
                </div>
              </div>
            );
          })}
          <Pagination page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} pageCount={pageCount} totalItems={totalItems} />
        </div>
      )}

      {showForm && (
        <Dialog open onOpenChange={(open) => { if (!open) setShowForm(false); }}>
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <form className="modal" style={{ maxWidth: 560 }} onSubmit={addWebsite}>
              <div className="modal-head"><DialogTitle variant="Sutra">Add website</DialogTitle><Button type="button" variant="icon" aria-label="Close" onClick={() => setShowForm(false)}><IconX /></Button></div>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="field"><Label>Name</Label><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Marketing site" required /></div>
                <div className="field"><Label>URL</Label><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com" required /></div>
                <Label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                  <Checkbox checked={isPublic} onCheckedChange={(checked) => setIsPublic(checked === true)} />
                  Show on public status page
                </Label>
                <Button type="button" variant="ghost" size="sm" style={{ alignSelf: "flex-start" }} onClick={() => setShowAdvanced((v) => !v)}>{showAdvanced ? "Hide advanced options" : "Advanced options (method, headers, auth, keyword…)"}</Button>
                {showAdvanced && <WebsiteAdvancedFields options={websiteOptions} onChange={setWebsiteOptions} />}
                {formError && <p style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{formError}</p>}
              </div>
              <div className="modal-foot"><Button type="button" variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button><Button variant="primary" type="submit">Create website</Button></div>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {editTarget && (
        <Dialog open onOpenChange={(open) => { if (!open) setEditTarget(null); }}>
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <form className="modal" style={{ maxWidth: 560 }} onSubmit={submitEdit}>
              <div className="modal-head"><DialogTitle variant="Sutra">Edit website</DialogTitle><Button type="button" variant="icon" aria-label="Close" onClick={() => setEditTarget(null)}><IconX /></Button></div>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="field"><Label>Name</Label><Input value={editName} onChange={(e) => setEditName(e.target.value)} required /></div>
                <div className="field"><Label>URL</Label><Input value={editUrl} onChange={(e) => setEditUrl(e.target.value)} required /></div>
                <Label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                  <Checkbox checked={editIsPublic} onCheckedChange={(checked) => setEditIsPublic(checked === true)} />
                  Show on public status page
                </Label>
                <Button type="button" variant="ghost" size="sm" style={{ alignSelf: "flex-start" }} onClick={() => setEditShowAdvanced((v) => !v)}>{editShowAdvanced ? "Hide advanced options" : "Advanced options (method, headers, auth, keyword…)"}</Button>
                {editShowAdvanced && <WebsiteAdvancedFields options={editWebsiteOptions} onChange={setEditWebsiteOptions} authConfigured={Boolean(editTarget.config.authConfigured)} />}
                {editError && <p style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{editError}</p>}
              </div>
              <div className="modal-foot"><Button type="button" variant="ghost" onClick={() => setEditTarget(null)}>Cancel</Button><Button variant="primary" type="submit">Save changes</Button></div>
            </form>
          </DialogContent>
        </Dialog>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Remove Website"
        description={<>Are you sure you want to remove <strong>{deleteTarget?.name}</strong>? This stops monitoring it and archives its history.</>}
        confirmLabel="Remove website"
        confirmVariant="danger"
        onConfirm={confirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
