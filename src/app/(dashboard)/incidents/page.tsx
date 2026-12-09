"use client";

import { FormEvent, MouseEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { StatusBadge, EmptyState, ErrorState } from "@/components/ui";
import { IconAlertTriangle, IconCheckCircle, IconDownload, IconFileText, IconSearch, IconX } from "@/components/icons";
import { useAutoRefresh } from "@/lib/useAutoRefresh";
import { RefreshControls } from "@/components/RefreshControls";
import { usePagination } from "@/lib/usePagination";
import { Pagination } from "@/components/Pagination";
import { AreaChart } from "@/components/Chart";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { TabBar } from "@/components/TabBar";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { SnoozeRowAction } from "@/components/features/f04-snooze";
import { Badge } from "@/components/ui/badge";
import { DownFor } from "@/components/features/f03-downfor";
import { SummaryStrip, SummaryStripSkeleton, type SummaryStripItem } from "@/components/SummaryStrip";

type Incident = {
  id: string;
  checkName: string;
  serverName?: string;
  severity: string;
  summary: string;
  status: string;
  openedAt: string;
  hasReport?: boolean;
  autoResolved?: boolean;
  checkId?: string;
  snoozedUntil?: string | null;
};

// The list endpoint returns the shared IncidentDto inside the standard envelope;
// map the DTO back to the fields this page renders.
type IncidentRow = {
  id: string;
  title: string;
  target: string;
  serverName: string | null;
  severity: string;
  status: string;
  acknowledged: boolean;
  createdAt: string;
  errorDetails: string | null;
  hasReport: boolean;
  autoResolved: boolean;
  checkId?: string;
  snoozedUntil?: string | null;
};

const fromDto = (i: IncidentRow): Incident => ({
  id: i.id,
  checkName: i.target || i.title,
  serverName: i.serverName ?? undefined,
  severity: i.severity,
  summary: i.errorDetails ? `${i.title} — ${i.errorDetails}` : i.title,
  status: i.status === "open" ? (i.acknowledged ? "acknowledged" : "open") : "resolved",
  openedAt: i.createdAt,
  hasReport: i.hasReport,
  autoResolved: i.autoResolved,
  checkId: i.checkId,
  snoozedUntil: i.snoozedUntil ?? null,
});

type Deletion = {
  id: string;
  checkName: string;
  serverName: string | null;
  severity: string;
  statusAtDeletion: string;
  openedAt: string;
  resolvedAt: string | null;
  deletedAt: string;
  deletedByEmail: string | null;
};

type MetricsResponse = {
  trend: { week: string; mttaMinutes: number | null; mttrMinutes: number | null }[];
  periods?: { days: number; total: number; resolvedCount: number; withRootCause: number; mttaMinutes: number | null; mttrMinutes: number | null; mttrMedianMinutes: number | null }[];
  last30Days: { mttaMinutes: number | null; mttrMinutes: number | null; resolvedCount: number };
};

const tabs = ["All", "Active", "Acknowledged", "Resolved", "Reports", "Deleted", "Metrics"] as const;

function formatMinutes(minutes: number | null): string {
  if (minutes === null) return "—";
  if (minutes < 60) return `${minutes.toFixed(1)}m`;
  return `${(minutes / 60).toFixed(1)}h`;
}

function exportIncidentsCsv(incidents: Incident[], currentTab: string) {
  const headers = [
    "Incident ID",
    "Check / Monitor",
    "Server / Host",
    "Severity",
    "Current Status",
    "Triggered At (UTC)",
    "Resolution Type",
    "Report Maintained",
    "Incident Summary",
  ];

  const escapeCsv = (str: string | null | undefined) => `"${(str || "").replace(/"/g, '""')}"`;

  const rows = incidents.map((i) => [
    i.id,
    escapeCsv(i.checkName),
    escapeCsv(i.serverName ?? "Worker-run"),
    i.severity.toUpperCase(),
    i.status.toUpperCase(),
    i.openedAt,
    i.autoResolved ? "Auto-Resolved" : i.status === "resolved" ? "Manual" : "Open",
    i.hasReport ? "YES" : "NO",
    escapeCsv(i.summary),
  ]);

  const csvContent = [headers.join(","), ...rows.map((r) => r.join(","))].join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `incidents-${currentTab.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportIncidentsMarkdown(incidents: Incident[], metrics: MetricsResponse | null) {
  const activeCount = incidents.filter((i) => i.status === "open").length;
  const ackCount = incidents.filter((i) => i.status === "acknowledged").length;
  const resCount = incidents.filter((i) => i.status === "resolved").length;
  const withReport = incidents.filter((i) => i.hasReport).length;
  const critCount = incidents.filter((i) => i.severity === "critical" && i.status !== "resolved").length;

  const lines: string[] = [
    `# Production Incident Tracking & Postmortem Report`,
    `_Generated on ${new Date().toUTCString()} by Sutra Production Monitor_`,
    "",
    "## 1. Executive Summary",
    `- **Total Recorded Incidents**: ${incidents.length}`,
    `- **Active / Open Incidents**: ${activeCount} (${critCount} Critical)`,
    `- **Acknowledged Incidents**: ${ackCount}`,
    `- **Resolved Incidents**: ${resCount}`,
    `- **Postmortem Reports Documented**: ${withReport} / ${incidents.length} (${Math.round((withReport / (incidents.length || 1)) * 100)}% coverage)`,
    `- **Mean Time to Resolve (MTTR 30d)**: ${formatMinutes(metrics?.last30Days.mttrMinutes ?? null)}`,
    `- **Mean Time to Acknowledge (MTTA 30d)**: ${formatMinutes(metrics?.last30Days.mttaMinutes ?? null)}`,
    "",
    "## 2. Active Incidents Requiring Attention",
    ...(incidents.filter((i) => i.status !== "resolved").length === 0
      ? ["_All services operational. No active incidents._"]
      : [
        "| Check / Monitor | Server | Severity | Opened At | Duration | Summary |",
        "| --- | --- | --- | --- | --- | --- |",
        ...incidents
          .filter((i) => i.status !== "resolved")
          .map((i) => {
            const durMin = Math.round((Date.now() - new Date(i.openedAt).getTime()) / 60000);
            const durStr = durMin < 60 ? `${durMin}m` : `${(durMin / 60).toFixed(1)}h`;
            return `| ${i.checkName} | ${i.serverName ?? "Worker-run"} | ${i.severity.toUpperCase()} | ${new Date(i.openedAt).toISOString().slice(0, 16).replace("T", " ")} | ${durStr} | ${(i.summary || "").replace(/\|/g, "-")} |`;
          }),
      ]),
    "",
    "## 3. Incident History & Report Status",
    "| Check / Monitor | Server | Status | Opened At | Report Saved? | Summary |",
    "| --- | --- | --- | --- | --- | --- |",
    ...incidents.slice(0, 50).map((i) =>
      `| ${i.checkName} | ${i.serverName ?? "Worker-run"} | ${i.status.toUpperCase()} | ${new Date(i.openedAt).toISOString().slice(0, 10)} | ${i.hasReport ? "YES (Documented)" : "NO (Pending)"} | ${(i.summary || "").replace(/\|/g, "-")} |`
    ),
    "",
    `_End of Incident Tracking Report._`,
  ];

  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `incident-tracking-report-${new Date().toISOString().slice(0, 10)}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function downloadSingleIncidentMarkdown(
  incident: Incident,
  reportForm?: { incidentName: string; issueImpact: string; whatHappened: string; resolvedBy: string; rca: string; resolutionAction: string; incidentDate: string }
) {
  const durationStr = incident.status === "resolved" ? "Resolved" : "Ongoing";
  const lines: string[] = [
    `# Postmortem: ${incident.checkName}`,
    "",
    "## Executive Summary",
    `- **Incident ID**: \`${incident.id}\``,
    `- **Status**: ${incident.status.toUpperCase()}`,
    `- **Severity**: ${incident.severity.toUpperCase()}`,
    `- **Target / Check**: ${incident.checkName}`,
    `- **Host / Server**: ${incident.serverName ?? "Worker-run"}`,
    `- **Triggered At**: ${new Date(incident.openedAt).toUTCString()}`,
    `- **Current Status**: ${durationStr}`,
    `- **Lead / Resolver**: ${reportForm?.resolvedBy || (incident.autoResolved ? "Auto-Resolved" : "Unassigned")}`,
    "",
    "## Impact Assessment",
    reportForm?.issueImpact || incident.summary || "No specific impact recorded.",
    "",
    "## Incident Description",
    reportForm?.whatHappened || incident.summary,
    "",
    "## Root Cause Analysis (RCA)",
    reportForm?.rca || "_No RCA documented yet._",
    "",
    "## Corrective & Preventative Actions",
    reportForm?.resolutionAction || "_No specific follow-up actions recorded._",
    "",
    `_Generated by Sutra Production Monitor on ${new Date().toISOString()}._`,
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `incident-${incident.id}-postmortem.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function IncidentsPage() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [tab, setTab] = useState<(typeof tabs)[number]>("All");
  const [search, setSearch] = useState("");
  const [severityFilter, setSeverityFilter] = useState<"all" | "critical" | "warning">("all");
  const [serverFilter, setServerFilter] = useState<string>("all");
  const [viewMode, setViewMode] = useState<"cards" | "table">("cards");
  const [initialLoading, setInitialLoading] = useState(true);
  const [me, setMe] = useState<{ email: string } | null>(null);
  const [deletions, setDeletions] = useState<Deletion[]>([]);

  // Report Modal states
  const [reportTarget, setReportTarget] = useState<Incident | null>(null);
  const [resolveOnReportSave, setResolveOnReportSave] = useState(false);
  const [loadingReport, setLoadingReport] = useState(false);
  const [reportError, setReportError] = useState("");
  const [form, setForm] = useState({
    incidentName: "",
    issueImpact: "",
    whatHappened: "",
    resolvedBy: "",
    rca: "",
    resolutionAction: "",
    incidentDate: "",
  });

  // Reports tab filters
  const [reportsFilter, setReportsFilter] = useState<"All" | "Saved" | "Needed">("All");
  const [reportsSearch, setReportsSearch] = useState("");

  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);
  const [deletingIncident, setDeletingIncident] = useState<Incident | null>(null);

  useEffect(() => {
    fetch("/api/incidents/metrics")
      .then((r) => r.json())
      .then((p: MetricsResponse) => {
        if (p.trend) setMetrics(p);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((p: { admin?: { email: string } }) => {
        if (p.admin) setMe(p.admin);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const syncTabFromUrl = () => {
      try {
        const q = new URLSearchParams(window.location.search).get("tab");
        if (q && tabs.includes(q as (typeof tabs)[number])) {
          setTab(q as (typeof tabs)[number]);
        }
      } catch {
        // ignore
      }
    };
    syncTabFromUrl();
    window.addEventListener("popstate", syncTabFromUrl);
    return () => window.removeEventListener("popstate", syncTabFromUrl);
  }, []);

  function fetchDeletions() {
    fetch("/api/incidents/deleted")
      .then((r) => r.json())
      .then((p: { deletions?: Deletion[] }) => {
        if (p.deletions) setDeletions(p.deletions);
      })
      .catch(() => undefined);
  }

  useEffect(() => {
    fetchDeletions();
  }, []);

  const fetchData = useCallback(async () => {
    try {
      const response = await fetch("/api/incidents", { cache: "no-store" });
      if (response.status === 401 && typeof window !== "undefined") {
        window.location.assign("/login");
        return;
      }
      if (!response.ok) throw new Error("Unable to load incidents.");
      const payload = (await response.json()) as { data?: { incidents?: IncidentRow[] } };
      if (payload.data?.incidents) setIncidents(payload.data.incidents.map(fromDto));
    } finally {
      setInitialLoading(false);
    }
  }, []);

  const refreshState = useAutoRefresh(fetchData);

  async function updateIncident(id: string, action: "acknowledge" | "resolve", event?: MouseEvent) {
    event?.preventDefault();
    event?.stopPropagation();
    const response = await fetch(`/api/incidents/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (response.ok) {
      setIncidents((current) =>
        current.map((i) => (i.id === id ? { ...i, status: action === "resolve" ? "resolved" : "acknowledged" } : i))
      );
    }
  }

  async function openReportModal(incident: Incident, forResolve: boolean, event?: MouseEvent) {
    event?.preventDefault();
    event?.stopPropagation();
    setReportError("");
    setReportTarget(incident);
    setResolveOnReportSave(forResolve);

    const initialDate = new Date().toISOString().slice(0, 10);
    setForm({
      incidentName: incident.checkName,
      issueImpact: incident.summary,
      whatHappened: `${incident.checkName}${incident.serverName ? ` on ${incident.serverName}` : ""} began failing at ${new Date(incident.openedAt).toLocaleString()}.`,
      resolvedBy: me?.email ?? "",
      rca: "",
      resolutionAction: "",
      incidentDate: initialDate,
    });

    if (incident.hasReport) {
      setLoadingReport(true);
      try {
        const res = await fetch(`/api/incidents/${incident.id}/report`);
        if (res.ok) {
          const data = (await res.json()) as {
            report?: {
              incidentName?: string;
              issueImpact?: string;
              whatHappened?: string;
              resolvedBy?: string;
              rca?: string;
              resolutionAction?: string;
              incidentDate?: string;
            };
          };
          if (data?.report) {
            setForm({
              incidentName: data.report.incidentName || incident.checkName,
              issueImpact: data.report.issueImpact || incident.summary,
              whatHappened:
                data.report.whatHappened ||
                `${incident.checkName}${incident.serverName ? ` on ${incident.serverName}` : ""} began failing at ${new Date(incident.openedAt).toLocaleString()}.`,
              resolvedBy: data.report.resolvedBy || me?.email || "",
              rca: data.report.rca || "",
              resolutionAction: data.report.resolutionAction || "",
              incidentDate: data.report.incidentDate
                ? String(data.report.incidentDate).slice(0, 10)
                : initialDate,
            });
          }
        }
      } catch {
        // ignore
      } finally {
        setLoadingReport(false);
      }
    }
  }

  async function submitReportForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reportTarget) return;
    setReportError("");
    const response = await fetch(`/api/incidents/${reportTarget.id}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      setReportError(payload?.error ?? "Could not save report.");
      return;
    }
    setIncidents((current) => current.map((i) => (i.id === reportTarget.id ? { ...i, hasReport: true } : i)));

    if (resolveOnReportSave) {
      await updateIncident(reportTarget.id, "resolve");
    }
    setReportTarget(null);
  }

  async function saveReportOnly() {
    if (!reportTarget) return;
    setReportError("");
    const response = await fetch(`/api/incidents/${reportTarget.id}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      setReportError(payload?.error ?? "Could not save report.");
      return;
    }
    setIncidents((current) => current.map((i) => (i.id === reportTarget.id ? { ...i, hasReport: true } : i)));
    setReportTarget(null);
  }

  async function skipReportAndResolve() {
    if (!reportTarget) return;
    await updateIncident(reportTarget.id, "resolve");
    setReportTarget(null);
  }

  function requestDelete(incident: Incident, event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    setDeletingIncident(incident);
  }

  async function performDeleteIncident() {
    if (!deletingIncident) return;
    const response = await fetch(`/api/incidents/${deletingIncident.id}`, { method: "DELETE" });
    if (response.ok) {
      setIncidents((current) => current.filter((i) => i.id !== deletingIncident.id));
      fetchDeletions();
    }
  }

  const counts = useMemo(
    () => ({
      All: incidents.length,
      Active: incidents.filter((i) => i.status === "open").length,
      Acknowledged: incidents.filter((i) => i.status === "acknowledged").length,
      Resolved: incidents.filter((i) => i.status === "resolved").length,
      Reports: incidents.filter((i) => i.hasReport).length,
      Deleted: deletions.length,
      Metrics: 0,
    }),
    [incidents, deletions]
  );

  const serverNames = useMemo(() => {
    const set = new Set<string>();
    for (const i of incidents) {
      if (i.serverName) set.add(i.serverName);
    }
    return Array.from(set).sort();
  }, [incidents]);

  const reportsList = useMemo(() => {
    return incidents.filter((i) => {
      const matchFilter =
        reportsFilter === "All" || (reportsFilter === "Saved" ? i.hasReport : !i.hasReport);
      const matchSearch =
        !reportsSearch ||
        `${i.checkName} ${i.serverName ?? ""} ${i.summary}`
          .toLowerCase()
          .includes(reportsSearch.toLowerCase());
      return matchFilter && matchSearch;
    });
  }, [incidents, reportsFilter, reportsSearch]);

  const visible = useMemo(() => {
    if (tab === "Deleted" || tab === "Metrics") return [];
    if (tab === "Reports") return reportsList;

    let baseList = incidents;
    if (tab === "Active") {
      baseList = incidents.filter((i) => i.status === "open");
    } else if (tab === "Acknowledged") {
      baseList = incidents.filter((i) => i.status === "acknowledged");
    } else if (tab === "Resolved") {
      baseList = incidents.filter((i) => i.status === "resolved");
    }

    return baseList.filter((i) => {
      if (severityFilter !== "all" && i.severity !== severityFilter) return false;
      if (serverFilter !== "all" && (i.serverName ?? "Worker-run") !== serverFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const matches =
          i.checkName.toLowerCase().includes(q) ||
          (i.serverName && i.serverName.toLowerCase().includes(q)) ||
          i.summary.toLowerCase().includes(q) ||
          i.severity.toLowerCase().includes(q) ||
          i.status.toLowerCase().includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }, [tab, reportsList, incidents, severityFilter, serverFilter, search]);

  const { page, setPage, pageSize, setPageSize, pageCount, pageItems, totalItems } = usePagination(visible);

  const summaryItems = useMemo<SummaryStripItem[]>(() => {
    const critOpen = incidents.filter((i) => i.status === "open" && i.severity === "critical").length;
    const missingReports = incidents.length - counts.Reports;
    return [
      {
        id: "all",
        label: "all incidents",
        value: counts.All,
        tone: "neutral",
        sub: `${counts.Active} active`,
        onClick: () => {
          setTab("All");
          setPage(1);
        },
        active: tab === "All",
        title: "View all recorded incidents",
      },
      {
        id: "active",
        label: "active incidents",
        value: counts.Active,
        tone: counts.Active > 0 ? "critical" : "good",
        sub: critOpen > 0 ? `${critOpen} critical` : "all normal",
        onClick: () => {
          setTab("Active");
          setPage(1);
        },
        active: tab === "Active",
        title: "Filter by active incidents",
      },
      {
        id: "acknowledged",
        label: "acknowledged",
        value: counts.Acknowledged,
        tone: counts.Acknowledged > 0 ? "warning" : "neutral",
        sub: "in progress",
        onClick: () => {
          setTab("Acknowledged");
          setPage(1);
        },
        active: tab === "Acknowledged",
        title: "Filter by acknowledged incidents",
      },
      {
        id: "resolved",
        label: "resolved",
        value: counts.Resolved,
        tone: "good",
        sub: "recovered",
        onClick: () => {
          setTab("Resolved");
          setPage(1);
        },
        active: tab === "Resolved",
        title: "Filter by resolved incidents",
      },
      {
        id: "reports",
        label: "incident reports",
        value: counts.Reports,
        tone: counts.Reports > 0 ? "good" : "neutral",
        sub: `${missingReports} pending`,
        onClick: () => {
          setTab("Reports");
          setPage(1);
        },
        active: tab === "Reports",
        title: "Track postmortem reports and RCA",
      },
      {
        id: "mttr",
        label: "MTTR (30d)",
        value: formatMinutes(metrics?.last30Days.mttrMinutes ?? null),
        tone: "neutral",
        sub: `${metrics?.last30Days.resolvedCount ?? 0} resolved`,
        onClick: () => {
          setTab("Metrics");
        },
        active: tab === "Metrics",
        title: "View incident MTTR metrics and trends",
      },
    ];
  }, [counts, incidents, metrics, tab, setPage]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Incidents</h1>
          <p>Failure detection, thresholds, reports &amp; response workflow.</p>
        </div>
        <div className="page-actions" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => exportIncidentsCsv(incidents, tab)}
            title="Export incidents tracking log as CSV"
          >
            <IconDownload className="icon-svg" style={{ height: 13, width: 13 }} />
            Export CSV
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => exportIncidentsMarkdown(incidents, metrics)}
            title="Export comprehensive incident postmortem tracking report as Markdown"
          >
            <IconFileText className="icon-svg" style={{ height: 13, width: 13 }} />
            Export Report (.md)
          </Button>
          <RefreshControls {...refreshState} />
        </div>
      </div>

      <SummaryStrip items={summaryItems} />

      <TabBar
        label="Incident views"
        active={tab}
        onChange={(t) => {
          setTab(t as (typeof tabs)[number]);
          setPage(1);
        }}
        tabs={tabs.map((t) => ({
          id: t,
          label: t,
          count: t !== "Metrics" ? counts[t] : undefined,
        }))}
      />

      {refreshState.lastError && incidents.length === 0 && (
        <div style={{ marginBottom: 12 }}>
          <ErrorState message="Unable to load incidents right now." details={refreshState.lastError} onRetry={refreshState.refresh} />
        </div>
      )}

      {tab === "Metrics" ? (
        !metrics ? (
          <Card>
            <CardContent style={{ color: "var(--text-faint)" }}>Loading&hellip;</CardContent>
          </Card>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="metric-row-3" style={{ gap: 14 }}>
              <div className="metric-tile">
                <div className="label">Mean time to acknowledge (30d)</div>
                <div className="value">{formatMinutes(metrics.last30Days.mttaMinutes)}</div>
              </div>
              <div className="metric-tile">
                <div className="label">Mean time to resolve (30d)</div>
                <div className="value">{formatMinutes(metrics.last30Days.mttrMinutes)}</div>
              </div>
              <div className="metric-tile">
                <div className="label">Incidents resolved (30d)</div>
                <div className="value">{metrics.last30Days.resolvedCount}</div>
              </div>
            </div>
            {metrics.periods && (
              <Card>
                <CardHeader><h2>Summary by period</h2></CardHeader>
                <CardContent>
                  <table style={{ width: "100%", fontSize: 12.5, borderCollapse: "collapse" }}>
                    <thead><tr style={{ textAlign: "left", color: "var(--text-faint)" }}><th>Period</th><th>Incidents</th><th>Resolved</th><th>MTTA</th><th>MTTR (mean)</th><th>MTTR (median)</th><th>With root cause</th></tr></thead>
                    <tbody>
                      {metrics.periods.map((p) => (
                        <tr key={p.days}><td>Last {p.days} days</td><td>{p.total}</td><td>{p.resolvedCount}</td><td>{formatMinutes(p.mttaMinutes)}</td><td>{formatMinutes(p.mttrMinutes)}</td><td>{formatMinutes(p.mttrMedianMinutes)}</td><td>{p.withRootCause}/{p.resolvedCount}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            )}
            <Card>
              <CardHeader>
                <h2>MTTA trend &mdash; last 90 days, by week</h2>
              </CardHeader>
              <CardContent>
                {metrics.trend.length === 0 ? (
                  <p style={{ color: "var(--text-faint)", fontSize: 12 }}>Not enough resolved incidents yet to chart a trend.</p>
                ) : (
                  <AreaChart data={metrics.trend.map((w) => w.mttaMinutes).filter((v): v is number => v != null)} color="var(--info-text)" unit="m" />
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <h2>MTTR trend &mdash; last 90 days, by week</h2>
              </CardHeader>
              <CardContent>
                {metrics.trend.length === 0 ? (
                  <p style={{ color: "var(--text-faint)", fontSize: 12 }}>Not enough resolved incidents yet to chart a trend.</p>
                ) : (
                  <AreaChart data={metrics.trend.map((w) => w.mttrMinutes).filter((v): v is number => v != null)} color="var(--accent)" unit="m" />
                )}
              </CardContent>
            </Card>
          </div>
        )
      ) : tab === "Deleted" ? (
        deletions.length === 0 ? (
          <Card>
            <EmptyState icon={<IconCheckCircle className="icon-svg" />} title="No deleted incidents" body="Incidents you delete are logged here — who, when, and what it was." />
          </Card>
        ) : (
          <div className="table-wrap">
            <Table variant="Sutra">
              <TableHeader>
                <TableRow>
                  <TableHead>Check</TableHead>
                  <TableHead>Server</TableHead>
                  <TableHead>Severity</TableHead>
                  <TableHead>Status at deletion</TableHead>
                  <TableHead>Opened</TableHead>
                  <TableHead>Deleted</TableHead>
                  <TableHead>Deleted by</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {deletions.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell><span className="cell-title">{d.checkName}</span></TableCell>
                    <TableCell>{d.serverName ?? "-"}</TableCell>
                    <TableCell><Badge variant="chip" style={{ textTransform: "capitalize" }}>{d.severity}</Badge></TableCell>
                    <TableCell style={{ textTransform: "capitalize" }}>{d.statusAtDeletion}</TableCell>
                    <TableCell className="mono">{new Date(d.openedAt).toLocaleString()}</TableCell>
                    <TableCell className="mono">{new Date(d.deletedAt).toLocaleString()}</TableCell>
                    <TableCell>{d.deletedByEmail ?? "-"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )
      ) : tab === "Reports" ? (
        /* Dedicated Incident Reports & Tracking View */
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="metric-row-4" style={{ gap: 12 }}>
            <div className="metric-tile">
              <div className="label">Total incidents logged</div>
              <div className="value tabular">{incidents.length}</div>
            </div>
            <div className="metric-tile">
              <div className="label">Reports documented</div>
              <div className="value tabular good">{counts.Reports}</div>
            </div>
            <div className="metric-tile">
              <div className="label">Reports pending</div>
              <div className="value tabular warning">{incidents.length - counts.Reports}</div>
            </div>
            <div className="metric-tile">
              <div className="label">Documentation coverage</div>
              <div className="value tabular">
                {Math.round((counts.Reports / (incidents.length || 1)) * 100)}%
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <div className="global-search" style={{ maxWidth: 280 }}>
                <IconSearch className="icon-svg" />
                <Input
                  variant="bare"
                  value={reportsSearch}
                  onChange={(e) => {
                    setReportsSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search incident reports..."
                />
              </div>
              <TabBar
                label="Report status filter"
                style={{ marginBottom: 0 }}
                active={reportsFilter}
                onChange={(f) => {
                  setReportsFilter(f as typeof reportsFilter);
                  setPage(1);
                }}
                tabs={[
                  { id: "All", label: `All (${incidents.length})` },
                  { id: "Saved", label: `Documented (${counts.Reports})` },
                  { id: "Needed", label: `Pending (${incidents.length - counts.Reports})` },
                ]}
              />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => exportIncidentsCsv(reportsList, "reports")}
                title="Export this reports view as CSV"
              >
                <IconDownload className="icon-svg" style={{ height: 13, width: 13 }} />
                Export CSV
              </Button>
            </div>
          </div>

          {reportsList.length === 0 ? (
            <Card>
              <EmptyState
                icon={<IconFileText className="icon-svg" />}
                title="No incident reports match this filter"
                body="Select 'All' to view all incidents and maintain their post-incident reports."
              />
            </Card>
          ) : (
            <div className="table-wrap">
              <Table variant="Sutra">
                <TableHeader>
                  <TableRow>
                    <TableHead>Incident / Check</TableHead>
                    <TableHead>Server</TableHead>
                    <TableHead>Severity</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Report status</TableHead>
                    <TableHead>Triggered</TableHead>
                    <TableHead style={{ textAlign: "right" }}>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pageItems.map((incident) => (
                    <TableRow key={incident.id}>
                      <TableCell>
                        <div style={{ display: "flex", flexDirection: "column" }}>
                          <Link href={`/incidents/${incident.id}`} className="cell-title link-accent">
                            {incident.checkName}
                          </Link>
                          <span style={{ fontSize: 11, color: "var(--text-faint)", maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {incident.summary}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>{incident.serverName ?? "Worker-run"}</TableCell>
                      <TableCell>
                        <StatusBadge
                          status={incident.severity === "critical" ? "critical" : "warning"}
                          label={incident.severity}
                        />
                      </TableCell>
                      <TableCell>
                        <Badge variant="chip" style={{ textTransform: "capitalize" }}>
                          {incident.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {incident.hasReport ? (
                          <Badge variant="chip" style={{ color: "var(--good-text)", background: "rgba(34, 197, 94, 0.12)" }}>
                            ✓ Documented
                          </Badge>
                        ) : (
                          <Badge variant="chip" style={{ color: "var(--warning-text)", background: "rgba(245, 158, 11, 0.12)" }}>
                            Pending Report
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="mono" style={{ fontSize: 11.5 }}>
                        {new Date(incident.openedAt).toLocaleDateString()} {new Date(incident.openedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </TableCell>
                      <TableCell style={{ textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6, alignItems: "center", justifyContent: "flex-end" }}>
                          <Button
                            variant={incident.hasReport ? "secondary" : "primary"}
                            size="sm"
                            onClick={(e) => void openReportModal(incident, false, e)}
                            title="Maintain post-incident report & RCA"
                          >
                            <IconFileText className="icon-svg" style={{ height: 12, width: 12 }} />
                            {incident.hasReport ? "Edit Report" : "Maintain Report"}
                          </Button>
                          <Button asChild variant="secondary" size="sm">
                            <Link href={`/incidents/${incident.id}`}>Details</Link>
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          <Pagination page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} pageCount={pageCount} totalItems={totalItems} />
        </div>
      ) : initialLoading && incidents.length === 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
          {Array.from({ length: 4 }).map((_, idx) => (
            <Card key={idx} style={{ padding: 16 }}>
              <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
                <div className="skeleton" style={{ width: 28, height: 28, borderRadius: "50%", flexShrink: 0 }} />
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="skeleton" style={{ width: "35%", height: 16, borderRadius: 4 }} />
                  <div className="skeleton" style={{ width: "65%", height: 12, borderRadius: 4 }} />
                </div>
                <div className="skeleton" style={{ width: 120, height: 28, borderRadius: 6, flexShrink: 0 }} />
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {/* Incident Search and Filter Toolbar */}
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between", marginTop: 4 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", flex: 1 }}>
              <div className="global-search" style={{ maxWidth: 300, width: "100%" }}>
                <IconSearch className="icon-svg" />
                <Input
                  variant="bare"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search check, server, reason..."
                />
                {search && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setSearch("");
                      setPage(1);
                    }}
                    style={{ padding: "0 6px", height: 20 }}
                    aria-label="Clear search"
                  >
                    <IconX style={{ width: 12, height: 12 }} />
                  </Button>
                )}
              </div>

              <select
                className="select"
                value={severityFilter}
                onChange={(e) => {
                  setSeverityFilter(e.target.value as typeof severityFilter);
                  setPage(1);
                }}
                style={{
                  padding: "6px 10px",
                  fontSize: 12,
                  borderRadius: "var(--radius)",
                  background: "var(--surface-1)",
                  border: "1px solid var(--border)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="all">All Severities</option>
                <option value="critical">Critical Only</option>
                <option value="warning">Warning Only</option>
              </select>

              {serverNames.length > 0 && (
                <select
                  className="select"
                  value={serverFilter}
                  onChange={(e) => {
                    setServerFilter(e.target.value);
                    setPage(1);
                  }}
                  style={{
                    padding: "6px 10px",
                    fontSize: 12,
                    borderRadius: "var(--radius)",
                    background: "var(--surface-1)",
                    border: "1px solid var(--border)",
                    color: "var(--text-primary)",
                    maxWidth: 220,
                  }}
                >
                  <option value="all">All Hosts ({serverNames.length})</option>
                  {serverNames.map((srv) => (
                    <option key={srv} value={srv}>
                      {srv}
                    </option>
                  ))}
                </select>
              )}

              {(search || severityFilter !== "all" || serverFilter !== "all") && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSearch("");
                    setSeverityFilter("all");
                    setServerFilter("all");
                    setPage(1);
                  }}
                  style={{ fontSize: 11.5 }}
                >
                  Reset filters
                </Button>
              )}
            </div>

            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <span className="mono" style={{ fontSize: 12, color: "var(--text-faint)" }}>
                {visible.length} {visible.length === 1 ? "incident" : "incidents"}
              </span>
              <div className="view-toggle">
                <Button
                  variant="unstyled"
                  data-state={viewMode === "cards" ? "on" : "off"}
                  onClick={() => setViewMode("cards")}
                  title="Cards view"
                >
                  Cards
                </Button>
                <Button
                  variant="unstyled"
                  data-state={viewMode === "table" ? "on" : "off"}
                  onClick={() => setViewMode("table")}
                  title="Table view"
                >
                  Table
                </Button>
              </div>
            </div>
          </div>

          {visible.length === 0 ? (
            <Card>
              <EmptyState
                icon={<IconCheckCircle className="icon-svg" />}
                title={
                  search || severityFilter !== "all" || serverFilter !== "all"
                    ? "No matching incidents"
                    : tab === "Active"
                      ? "Everything is operating normally"
                      : tab === "All"
                        ? "No incidents recorded"
                        : `No ${tab.toLowerCase()} incidents`
                }
                body={
                  search || severityFilter !== "all" || serverFilter !== "all"
                    ? "Try adjusting or clearing your search and filters."
                    : tab === "Active"
                      ? "No open incidents right now."
                      : tab === "All"
                        ? "All checks are reporting normally."
                        : "Nothing to show in this view."
                }
                tone={tab === "Active" || tab === "All" ? "positive" : "neutral"}
              />
            </Card>
          ) : viewMode === "table" ? (
            <div className="table-wrap">
              <Table variant="Sutra">
                <TableHeader>
                  <TableRow>
                    <TableHead>Incident / Check</TableHead>
                    <TableHead>Server</TableHead>
                    <TableHead>Severity</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Triggered</TableHead>
                    <TableHead>Report</TableHead>
                    <TableHead style={{ textAlign: "right" }}>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pageItems.map((incident) => (
                    <TableRow key={incident.id}>
                      <TableCell>
                        <div style={{ display: "flex", flexDirection: "column" }}>
                          <Link href={`/incidents/${incident.id}`} className="cell-title link-accent">
                            {incident.checkName}
                          </Link>
                          <span
                            style={{
                              fontSize: 11,
                              color: "var(--text-faint)",
                              maxWidth: 360,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {incident.summary}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>{incident.serverName ?? "Worker-run"}</TableCell>
                      <TableCell>
                        <StatusBadge
                          status={incident.severity === "critical" ? "critical" : "warning"}
                          label={incident.severity}
                        />
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant="chip"
                          style={{
                            textTransform: "capitalize",
                            color:
                              incident.status === "open"
                                ? "var(--critical-text)"
                                : incident.status === "acknowledged"
                                  ? "var(--warning-text)"
                                  : "var(--good-text)",
                            background:
                              incident.status === "open"
                                ? "rgba(239, 68, 68, 0.12)"
                                : incident.status === "acknowledged"
                                  ? "rgba(245, 158, 11, 0.12)"
                                  : "rgba(34, 197, 94, 0.12)",
                          }}
                        >
                          {incident.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="mono" style={{ fontSize: 11.5 }}>
                        <div>
                          {new Date(incident.openedAt).toLocaleDateString()}{" "}
                          {new Date(incident.openedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </div>
                        {incident.status !== "resolved" && <DownFor since={incident.openedAt} compact />}
                      </TableCell>
                      <TableCell>
                        {incident.hasReport ? (
                          <Badge variant="chip" style={{ color: "var(--good-text)", background: "rgba(34, 197, 94, 0.12)" }}>
                            ✓ Documented
                          </Badge>
                        ) : (
                          <Badge variant="chip" style={{ color: "var(--warning-text)", background: "rgba(245, 158, 11, 0.12)" }}>
                            Pending
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell style={{ textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6, alignItems: "center", justifyContent: "flex-end" }}>
                          <Button asChild variant="secondary" size="sm">
                            <Link href={`/incidents/${incident.id}`}>Details</Link>
                          </Button>
                          <Button
                            variant={incident.hasReport ? "secondary" : "ghost"}
                            size="sm"
                            onClick={(e) => void openReportModal(incident, false, e)}
                            title="Maintain post-incident report & RCA"
                          >
                            <IconFileText className="icon-svg" style={{ height: 12, width: 12 }} />
                            {incident.hasReport ? "Edit" : "Report"}
                          </Button>
                          {incident.status !== "resolved" && (
                            <>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={(e) => updateIncident(incident.id, "acknowledge", e)}
                                disabled={incident.status !== "open"}
                              >
                                Ack
                              </Button>
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={(e) => void openReportModal(incident, true, e)}
                              >
                                Resolve
                              </Button>
                              <SnoozeRowAction
                                checkId={incident.checkId}
                                failing
                                row={incident}
                                onChanged={() => void fetchData().catch(() => undefined)}
                              />
                            </>
                          )}
                          <Button variant="danger" size="sm" onClick={(e) => requestDelete(incident, e)}>
                            Delete
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {pageItems.map((incident) => (
                <div
                  key={incident.id}
                  className="inc-card"
                  style={{
                    background: "var(--surface-1)",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius)",
                    padding: "10px 14px",
                  }}
                >
                  <IconAlertTriangle
                    className="icon-svg"
                    style={{
                      color: incident.severity === "critical" ? "var(--critical)" : "var(--warning)",
                      marginTop: 2,
                      flexShrink: 0,
                    }}
                  />
                  <div className="inc-card-main">
                    <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                      <Link href={`/incidents/${incident.id}`} className="link-accent">
                        {incident.checkName}
                      </Link>
                      {incident.serverName && (
                        <span style={{ color: "var(--text-faint)", fontWeight: 400 }}>
                          {" "}
                          &middot; {incident.serverName}
                        </span>
                      )}
                    </div>
                    <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 4 }}>
                      {incident.summary}
                    </div>
                    <div className="mono" style={{ color: "var(--text-faint)", fontSize: 11, marginTop: 6 }}>
                      Opened {new Date(incident.openedAt).toLocaleString()}
                    </div>
                    {incident.status !== "resolved" && <DownFor since={incident.openedAt} className="f03-downfor--block" />}
                  </div>
                  <div className="inc-card-actions">
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <StatusBadge status={incident.severity === "critical" ? "critical" : "warning"} label={incident.severity} />
                      <Badge
                        variant="chip"
                        style={{
                          textTransform: "capitalize",
                          color:
                            incident.status === "open"
                              ? "var(--critical-text)"
                              : incident.status === "acknowledged"
                                ? "var(--warning-text)"
                                : "var(--good-text)",
                          background:
                            incident.status === "open"
                              ? "rgba(239, 68, 68, 0.12)"
                              : incident.status === "acknowledged"
                                ? "rgba(245, 158, 11, 0.12)"
                                : "rgba(34, 197, 94, 0.12)",
                        }}
                      >
                        {incident.status}
                      </Badge>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                      <Button asChild variant="secondary" size="sm">
                        <Link href={`/incidents/${incident.id}`}>Details</Link>
                      </Button>
                      <Button
                        variant={incident.hasReport ? "secondary" : "ghost"}
                        size="sm"
                        onClick={(e) => void openReportModal(incident, false, e)}
                        title="Maintain incident report / RCA"
                        style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                      >
                        <IconFileText className="icon-svg" style={{ height: 12, width: 12 }} />
                        {incident.hasReport ? "Edit Report" : "Maintain Report"}
                      </Button>
                      {incident.status !== "resolved" && (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={(e) => updateIncident(incident.id, "acknowledge", e)}
                            disabled={incident.status !== "open"}
                          >
                            Acknowledge
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={(e) => void openReportModal(incident, true, e)}
                          >
                            Resolve
                          </Button>
                          <SnoozeRowAction
                            checkId={incident.checkId}
                            failing
                            row={incident}
                            onChanged={() => void fetchData().catch(() => undefined)}
                          />
                        </>
                      )}
                      {incident.status === "resolved" && incident.autoResolved && (
                        <Badge variant="chip" title="Closed automatically when the check recovered" style={{ color: "var(--good-text)" }}>
                          Auto resolved
                        </Badge>
                      )}
                      {incident.hasReport ? (
                        <Badge variant="chip" style={{ color: "var(--good-text)", background: "rgba(34, 197, 94, 0.12)" }}>
                          ✓ Report saved
                        </Badge>
                      ) : (
                        <Badge variant="chip" style={{ color: "var(--warning-text)", background: "rgba(245, 158, 11, 0.12)" }}>
                          Report needed
                        </Badge>
                      )}
                      <Button variant="danger" size="sm" onClick={(e) => requestDelete(incident, e)}>
                        Delete
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          <Pagination page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} pageCount={pageCount} totalItems={totalItems} />
        </div>
      )}

      {/* Structured Incident Report Modal (for maintaining while active OR resolving) */}
      {reportTarget && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setReportTarget(null);
          }}
        >
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <form className="modal" style={{ maxWidth: 600 }} onSubmit={submitReportForm}>
              <div className="modal-head">
                <div>
                  <DialogTitle variant="Sutra">
                    {resolveOnReportSave
                      ? "Resolve Incident & Save Report"
                      : reportTarget.hasReport
                        ? "Edit Incident Report & RCA"
                        : "Maintain Incident Report"}
                  </DialogTitle>
                  <p style={{ color: "var(--text-faint)", fontSize: 11.5, margin: "2px 0 0 0" }}>
                    {reportTarget.checkName} {reportTarget.serverName ? `· ${reportTarget.serverName}` : ""}
                  </p>
                </div>
                <Button type="button" variant="icon" aria-label="Close" onClick={() => setReportTarget(null)}>
                  <IconX />
                </Button>
              </div>

              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14, maxHeight: "70vh", overflowY: "auto" }}>
                {loadingReport ? (
                  <p style={{ color: "var(--text-faint)", fontSize: 12 }}>Loading saved incident report...</p>
                ) : (
                  <>
                    <p style={{ color: "var(--text-faint)", fontSize: 12, margin: 0 }}>
                      Maintain RCA, business impact, and resolution actions to track this incident over time.
                    </p>
                    <div className="field">
                      <Label>Incident Name</Label>
                      <Input
                        value={form.incidentName}
                        onChange={(e) => setForm({ ...form, incidentName: e.target.value })}
                        required
                      />
                    </div>
                    <div className="field">
                      <Label>Issue / Business Impact</Label>
                      <Textarea
                        style={{ minHeight: 60, resize: "vertical", fontFamily: "inherit" }}
                        value={form.issueImpact}
                        onChange={(e) => setForm({ ...form, issueImpact: e.target.value })}
                        placeholder="What systems, endpoints or customers were impacted?"
                        required
                      />
                    </div>
                    <div className="field">
                      <Label>What Happened (Description)</Label>
                      <Textarea
                        style={{ minHeight: 60, resize: "vertical", fontFamily: "inherit" }}
                        value={form.whatHappened}
                        onChange={(e) => setForm({ ...form, whatHappened: e.target.value })}
                        placeholder="Detailed timeline and description of the failure..."
                        required
                      />
                    </div>
                    <div className="field">
                      <Label>Lead / Resolver</Label>
                      <Input
                        value={form.resolvedBy}
                        onChange={(e) => setForm({ ...form, resolvedBy: e.target.value })}
                        placeholder="email@example.com"
                        required
                      />
                    </div>
                    <div className="field">
                      <Label>Root Cause Analysis (RCA)</Label>
                      <Textarea
                        style={{ minHeight: 80, resize: "vertical", fontFamily: "inherit" }}
                        value={form.rca}
                        onChange={(e) => setForm({ ...form, rca: e.target.value })}
                        placeholder="What was the underlying root cause? (e.g. OOM, disk exhaustion, dependency timeout)"
                        required
                      />
                    </div>
                    <div className="field">
                      <Label>Resolution &amp; Preventative Action Taken</Label>
                      <Textarea
                        style={{ minHeight: 70, resize: "vertical", fontFamily: "inherit" }}
                        value={form.resolutionAction}
                        onChange={(e) => setForm({ ...form, resolutionAction: e.target.value })}
                        placeholder="How was this fixed and what preventative steps are taken to avoid recurrence?"
                        required
                      />
                    </div>
                    <div className="field">
                      <Label>Incident Date</Label>
                      <Input
                        type="date"
                        value={form.incidentDate}
                        onChange={(e) => setForm({ ...form, incidentDate: e.target.value })}
                        required
                      />
                    </div>
                    {reportError && <p style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{reportError}</p>}
                  </>
                )}
              </div>

              <div
                className="modal-foot"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <Button type="button" variant="ghost" onClick={() => setReportTarget(null)}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => downloadSingleIncidentMarkdown(reportTarget, form)}
                    title="Export postmortem report as Markdown"
                  >
                    <IconFileText className="icon-svg" style={{ height: 12, width: 12 }} />
                    Download Postmortem (.md)
                  </Button>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  {resolveOnReportSave ? (
                    <>
                      <Button type="button" variant="ghost" onClick={skipReportAndResolve}>
                        Resolve without report
                      </Button>
                      <Button variant="primary" type="submit">
                        Save &amp; Resolve
                      </Button>
                    </>
                  ) : (
                    <>
                      {reportTarget.status !== "resolved" && (
                        <Button type="button" variant="secondary" onClick={saveReportOnly}>
                          Save Report (Keep Active)
                        </Button>
                      )}
                      <Button variant="primary" type="submit">
                        {reportTarget.status !== "resolved" ? "Save & Resolve" : "Save Report"}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}

      <ConfirmDialog
        open={Boolean(deletingIncident)}
        title="Delete Incident"
        description={
          <span>
            Are you sure you want to delete incident <strong>{deletingIncident?.checkName}</strong>? This cannot be undone.
          </span>
        }
        confirmLabel="Delete Incident"
        confirmVariant="danger"
        onConfirm={performDeleteIncident}
        onClose={() => setDeletingIncident(null)}
      />
    </div>
  );
}
