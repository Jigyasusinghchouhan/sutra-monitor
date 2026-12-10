"use client";

import Link from "next/link";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { ageFromIso, fmtDateTime } from "@/lib/ui-format";
import { StatusTag } from "@/components/Badges";
import { ApiErrorState } from "@/components/features/f13-states";
import type { IncidentDto } from "@/lib/api-types";

const MAX = 10;

/** Recent incidents for ONE server (newest first), from the existing incidents API. */
export function useServerIncidents(serverId: string) {
  return useLiveData<IncidentDto[]>(() => api.incidents().then((all) => all.filter((i) => i.serverId === serverId)), `srv-incidents:${serverId}`);
}

export function ServerIncidents({ live }: { live: ReturnType<typeof useServerIncidents> }) {
  const { data, error, reload } = live;
  if (!data) return error ? <ApiErrorState error={error} fallback="Couldn't load incidents." onRetry={() => void reload()} /> : <div className="muted" aria-busy="true">Loading incidents…</div>;
  if (data.length === 0) return <div className="muted" role="status">No incidents for this server. Nothing has failed since monitoring began.</div>;
  return (
    <>
      <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {data.slice(0, MAX).map((i) => (
          <li key={i.id} style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "space-between" }}>
            <span className="min-0">
              <Link href={`/incidents/${i.id}`} className="link-accent cell-title">{i.title}</Link>
              <span className="cell-sub">{i.type} · {i.target} · opened <span title={fmtDateTime(i.createdAt)}>{ageFromIso(i.createdAt)}</span>{i.resolvedAt ? ` · resolved ${ageFromIso(i.resolvedAt)}` : ""}</span>
            </span>
            <span style={{ display: "flex", gap: 6 }}><StatusTag kind="severity" value={i.severity} /><StatusTag kind="incident" value={i.status} /></span>
          </li>
        ))}
      </ul>
      {data.length > MAX && <Link href="/incidents" className="link-accent">View all {data.length} incidents</Link>}
    </>
  );
}
