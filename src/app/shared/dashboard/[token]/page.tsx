"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ErrorState, Skeleton } from "@/components/ui";
import { DashboardCanvas, type WidgetFetcher } from "@/components/dashboards/DashboardCanvas";
import { dashboardsApi, type DashboardOptions } from "@/lib/dashboards-client";
import type { DashboardDefinition } from "@/lib/dashboards";
import "@/components/dashboards/dashboards.css";

/** Public read-only dashboard opened through a signed link. No navigation chrome, no links into the (login-only) app. */
export default function SharedDashboardPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<{ name: string; description: string; definition: DashboardDefinition; options: DashboardOptions } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    dashboardsApi.sharedGet(token)
      .then((r) => setData({ name: r.dashboard.name, description: r.dashboard.description, definition: r.dashboard.definition, options: r.options }))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load the dashboard."));
  }, [token]);

  const fetcher: WidgetFetcher = (widget, values, range) => dashboardsApi.sharedWidgetData(token, widget.id, values, range);

  return (
    <main style={{ maxWidth: 1200, margin: "0 auto", padding: 16 }}>
      {error ? <ErrorState title="Dashboard unavailable" message={error} />
        : !data ? <Skeleton height={200} />
        : (<>
            <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>{data.name}</h1>
            {data.description && <p style={{ color: "var(--text-faint)", margin: "2px 0 0" }}>{data.description}</p>}
            <DashboardCanvas definition={data.definition} options={data.options} optionsLoading={false} fetcher={fetcher} links={false} />
          </>)}
    </main>
  );
}
