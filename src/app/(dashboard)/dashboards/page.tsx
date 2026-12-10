"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { dashboardsApi, type DashboardSummary, type TemplateInfo } from "@/lib/dashboards-client";
import type { TemplateKey } from "@/lib/dashboard-templates";
import "@/components/dashboards/dashboards.css";

export default function DashboardsPage() {
  const router = useRouter();
  const [items, setItems] = useState<DashboardSummary[] | null>(null);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await dashboardsApi.list();
      setItems(r.dashboards); setTemplates(r.templates); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load dashboards."); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(fn: () => Promise<{ dashboard: { id: string } } | void>, openNew = false) {
    setBusy(true); setActionError(null);
    try {
      const r = await fn();
      if (openNew && r) router.push(`/dashboards/${r.dashboard.id}`); else await load();
    } catch (e) { setActionError(e instanceof Error ? e.message : "Action failed."); }
    finally { setBusy(false); }
  }

  const fromTemplate = (key: TemplateKey) => run(() => dashboardsApi.create({ template: key }), true);
  const blank = () => run(() => dashboardsApi.create({ name: "Untitled dashboard" }), true);

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Dashboards</h1><p>Build your own views of servers, checks, incidents and custom metrics.</p></div>
        <Button variant="primary" disabled={busy} onClick={blank}>New dashboard</Button>
      </div>
      {actionError && <div role="alert" style={{ color: "var(--critical-text)", margin: "8px 0" }}>{actionError}</div>}

      {error ? <ErrorState message={error} onRetry={() => void load()} />
        : !items ? <Skeleton height={120} />
        : items.length === 0 ? (
          <EmptyState title="No dashboards yet" description="Start from a template built from your real servers and websites, or create a blank one." />
        ) : (
          <div className="dash-card-grid" style={{ marginTop: 12 }}>
            {items.map((d) => (
              <div className="dash-card" key={d.id}>
                <h3><Link href={`/dashboards/${d.id}`}>{d.name}</Link></h3>
                <p>{d.description || `${d.widgetCount} widget${d.widgetCount === 1 ? "" : "s"}`}</p>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {d.shared && <Badge variant="count">Shared</Badge>}
                  {d.hasShareLink && <Badge variant="count">Link</Badge>}
                  {d.ownerEmail && <span style={{ color: "var(--text-faint)", fontSize: "var(--fs-xs)" }}>{d.ownerEmail}</span>}
                </div>
                <div className="actions">
                  <Button variant="secondary" size="sm" asChild><Link href={`/dashboards/${d.id}`}>Open</Link></Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(async () => { const r = await dashboardsApi.duplicate(d.id); return r; }, true)}>Duplicate</Button>
                </div>
              </div>
            ))}
          </div>
        )}

      <h2 style={{ fontSize: "var(--fs-md)", margin: "24px 0 8px" }}>Start from a template</h2>
      <div className="dash-card-grid">
        {templates.map((t) => (
          <div className="dash-card" key={t.key}>
            <h3>{t.name}</h3>
            <p>{t.description}</p>
            <div className="actions"><Button variant="secondary" size="sm" disabled={busy} onClick={() => void fromTemplate(t.key)}>Create from template</Button></div>
          </div>
        ))}
      </div>

    </div>
  );
}
